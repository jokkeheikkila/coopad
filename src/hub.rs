use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use dashmap::mapref::entry::Entry;
use dashmap::DashMap;
use tokio::sync::broadcast;

pub struct TokenBucket {
    tokens: f64,
    capacity: f64,
    refill_per_sec: f64,
    last: Instant,
}

impl TokenBucket {
    pub fn new(rate_per_sec: f64, burst: f64) -> Self {
        Self {
            tokens: burst,
            capacity: burst,
            refill_per_sec: rate_per_sec,
            last: Instant::now(),
        }
    }

    pub fn allow(&mut self) -> bool {
        let now = Instant::now();
        let elapsed = now.duration_since(self.last).as_secs_f64();
        self.last = now;
        self.tokens = (self.tokens + elapsed * self.refill_per_sec).min(self.capacity);
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

struct IpRateState {
    saves: TokenBucket,
    creates: TokenBucket,
    sessions: TokenBucket,
    last_seen: Instant,
}

impl IpRateState {
    fn new() -> Self {
        Self {
            saves: TokenBucket::new(50.0, 160.0),
            creates: TokenBucket::new(0.5, 15.0),
            sessions: TokenBucket::new(2.0, 25.0),
            last_seen: Instant::now(),
        }
    }
}

#[derive(Clone, Debug)]
pub enum BroadcastMsg {
    Update {
        sender_id: u64,
        version: u64,
        peers: u32,
        created_at: u64,
        updated_at: u64,
        ciphertext: Bytes,
    },
    Peers {
        peers: u32,
    },
}

pub struct Room {
    tx: broadcast::Sender<BroadcastMsg>,
    peers: AtomicUsize,
}

impl Room {
    pub fn peer_count(&self) -> u32 {
        self.peers.load(Ordering::Acquire) as u32
    }

    pub fn subscribe(&self) -> broadcast::Receiver<BroadcastMsg> {
        self.tx.subscribe()
    }

    pub fn broadcast(&self, msg: BroadcastMsg) {
        let _ = self.tx.send(msg);
    }
}

pub struct Hub {
    rooms: DashMap<String, Arc<Room>>,
    ip_conns: DashMap<IpAddr, usize>,
    ip_rates: DashMap<IpAddr, IpRateState>,
    next_client_id: AtomicU64,
    max_conns_per_ip: usize,
}

impl Hub {
    pub fn new(max_conns_per_ip: usize) -> Self {
        Self {
            rooms: DashMap::new(),
            ip_conns: DashMap::new(),
            ip_rates: DashMap::new(),
            next_client_id: AtomicU64::new(1),
            max_conns_per_ip,
        }
    }

    fn maybe_prune_ip_rates(&self) {
        if self.ip_rates.len() > 4096 {
            let cutoff = Duration::from_secs(300);
            self.ip_rates
                .retain(|_, state| state.last_seen.elapsed() < cutoff);
        }
    }

    pub fn allow_ip_save(&self, ip: IpAddr) -> bool {
        self.maybe_prune_ip_rates();
        let mut entry = self.ip_rates.entry(ip).or_insert_with(IpRateState::new);
        entry.last_seen = Instant::now();
        entry.saves.allow()
    }

    pub fn allow_ip_create(&self, ip: IpAddr) -> bool {
        self.maybe_prune_ip_rates();
        let mut entry = self.ip_rates.entry(ip).or_insert_with(IpRateState::new);
        entry.last_seen = Instant::now();
        entry.creates.allow()
    }

    pub fn allow_ip_session(&self, ip: IpAddr) -> bool {
        self.maybe_prune_ip_rates();
        let mut entry = self.ip_rates.entry(ip).or_insert_with(IpRateState::new);
        entry.last_seen = Instant::now();
        entry.sessions.allow()
    }

    pub fn next_client_id(&self) -> u64 {
        self.next_client_id.fetch_add(1, Ordering::Relaxed)
    }

    /// Attempts to reserve a WebSocket connection slot for `ip`.
    pub fn try_acquire_ip(&self, ip: IpAddr) -> bool {
        match self.ip_conns.entry(ip) {
            Entry::Occupied(mut entry) => {
                if *entry.get() >= self.max_conns_per_ip {
                    return false;
                }
                *entry.get_mut() += 1;
                true
            }
            Entry::Vacant(entry) => {
                if self.max_conns_per_ip == 0 {
                    return false;
                }
                entry.insert(1);
                true
            }
        }
    }

    pub fn release_ip(&self, ip: IpAddr) {
        if let Entry::Occupied(mut entry) = self.ip_conns.entry(ip) {
            if *entry.get() <= 1 {
                entry.remove();
            } else {
                *entry.get_mut() -= 1;
            }
        }
    }

    /// Atomically joins (or creates) a room and returns `(room, new_peer_count)`.
    pub fn join_room(&self, pad_id: &str) -> (Arc<Room>, u32) {
        let entry = self.rooms.entry(pad_id.to_string()).or_insert_with(|| {
            let (tx, _) = broadcast::channel(64);
            Arc::new(Room {
                tx,
                peers: AtomicUsize::new(0),
            })
        });
        let count = entry.peers.fetch_add(1, Ordering::AcqRel) + 1;
        (Arc::clone(entry.value()), count as u32)
    }

    /// Atomically leaves a room, evicting it from RAM when the last peer disconnects.
    /// Returns `(remaining_peers, optional_room_for_broadcast)`.
    pub fn leave_room(&self, pad_id: &str) -> (u32, Option<Arc<Room>>) {
        match self.rooms.entry(pad_id.to_string()) {
            Entry::Occupied(entry) => {
                let prev = entry.get().peers.fetch_sub(1, Ordering::AcqRel);
                let rem = prev.saturating_sub(1);
                if rem == 0 {
                    entry.remove();
                    (0, None)
                } else {
                    (rem as u32, Some(Arc::clone(entry.get())))
                }
            }
            Entry::Vacant(_) => (0, None),
        }
    }

    pub fn active_room_count(&self) -> usize {
        self.rooms.len()
    }
}

/// Ensures IP slot and room membership are always released even if a socket task aborts.
pub struct ConnectionGuard {
    hub: Arc<Hub>,
    ip: IpAddr,
    pad_id: Option<String>,
}

impl ConnectionGuard {
    pub fn new(hub: Arc<Hub>, ip: IpAddr) -> Self {
        Self {
            hub,
            ip,
            pad_id: None,
        }
    }

    pub fn attach_room(&mut self, pad_id: String) -> (Arc<Room>, u32) {
        let res = self.hub.join_room(&pad_id);
        self.pad_id = Some(pad_id);
        res
    }
}

impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        if let Some(pad_id) = self.pad_id.take() {
            let (remaining, room) = self.hub.leave_room(&pad_id);
            if let Some(room) = room {
                room.broadcast(BroadcastMsg::Peers { peers: remaining });
            }
        }
        self.hub.release_ip(self.ip);
    }
}
