use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::Bytes;
use tokio::sync::broadcast;

const PRUNE_THRESHOLD: usize = 4096;
const PRUNE_MIN_INTERVAL: Duration = Duration::from_secs(5);
const RATE_ENTRY_TTL: Duration = Duration::from_secs(300);
const MAX_TRACKED_IPS: usize = 16_384;

/// Canonicalizes client IPs for rate limiting and connection caps:
/// - IPv4-mapped IPv6 (`::ffff:a.b.c.d`) maps to IPv4 `a.b.c.d`.
/// - Global/unicast IPv6 addresses are masked to their `/64` network prefix
///   so an attacker rotating across a single `/64` allocation shares one bucket.
pub fn normalize_ip_key(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(v4) => IpAddr::V4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return IpAddr::V4(v4);
            }
            if v6.is_loopback() {
                return IpAddr::V6(v6);
            }
            let seg = v6.segments();
            IpAddr::V6(Ipv6Addr::new(seg[0], seg[1], seg[2], seg[3], 0, 0, 0, 0))
        }
    }
}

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
    fn new(now: Instant) -> Self {
        Self {
            saves: TokenBucket::new(50.0, 160.0),
            creates: TokenBucket::new(0.5, 15.0),
            sessions: TokenBucket::new(2.0, 25.0),
            last_seen: now,
        }
    }
}

struct IpRateTable {
    entries: HashMap<IpAddr, IpRateState>,
    last_prune: Instant,
}

impl IpRateTable {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            last_prune: Instant::now(),
        }
    }

    fn with_entry<F>(&mut self, raw_ip: IpAddr, check: F) -> bool
    where
        F: FnOnce(&mut IpRateState) -> bool,
    {
        let key = normalize_ip_key(raw_ip);
        let now = Instant::now();

        if self.entries.len() > PRUNE_THRESHOLD
            && now.duration_since(self.last_prune) >= PRUNE_MIN_INTERVAL
        {
            self.last_prune = now;
            self.entries
                .retain(|_, state| now.duration_since(state.last_seen) < RATE_ENTRY_TTL);
        }

        if !self.entries.contains_key(&key) && self.entries.len() >= MAX_TRACKED_IPS {
            self.last_prune = now;
            self.entries
                .retain(|_, state| now.duration_since(state.last_seen) < RATE_ENTRY_TTL);
            if self.entries.len() >= MAX_TRACKED_IPS {
                if let Some(oldest_key) = self
                    .entries
                    .iter()
                    .min_by_key(|(_, st)| st.last_seen)
                    .map(|(&k, _)| k)
                {
                    self.entries.remove(&oldest_key);
                }
            }
        }

        let entry = self
            .entries
            .entry(key)
            .or_insert_with(|| IpRateState::new(now));
        entry.last_seen = now;
        check(entry)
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
    rooms: Mutex<HashMap<String, Arc<Room>>>,
    ip_conns: Mutex<HashMap<IpAddr, usize>>,
    ip_rates: Mutex<IpRateTable>,
    next_client_id: AtomicU64,
    max_conns_per_ip: usize,
}

impl Hub {
    pub fn new(max_conns_per_ip: usize) -> Self {
        Self {
            rooms: Mutex::new(HashMap::new()),
            ip_conns: Mutex::new(HashMap::new()),
            ip_rates: Mutex::new(IpRateTable::new()),
            next_client_id: AtomicU64::new(1),
            max_conns_per_ip,
        }
    }

    pub fn allow_ip_save(&self, ip: IpAddr) -> bool {
        let mut table = self.ip_rates.lock().expect("ip_rates mutex poisoned");
        table.with_entry(ip, |st| st.saves.allow())
    }

    pub fn allow_ip_create(&self, ip: IpAddr) -> bool {
        let mut table = self.ip_rates.lock().expect("ip_rates mutex poisoned");
        table.with_entry(ip, |st| st.creates.allow())
    }

    pub fn allow_ip_session(&self, ip: IpAddr) -> bool {
        let mut table = self.ip_rates.lock().expect("ip_rates mutex poisoned");
        table.with_entry(ip, |st| st.sessions.allow())
    }

    pub fn next_client_id(&self) -> u64 {
        self.next_client_id.fetch_add(1, Ordering::Relaxed)
    }

    /// Attempts to reserve a WebSocket connection slot for `ip` (normalized to IPv6 `/64`).
    pub fn try_acquire_ip(&self, ip: IpAddr) -> bool {
        if self.max_conns_per_ip == 0 {
            return false;
        }
        let key = normalize_ip_key(ip);
        let mut map = self.ip_conns.lock().expect("ip_conns mutex poisoned");
        match map.entry(key) {
            Entry::Occupied(mut entry) => {
                if *entry.get() >= self.max_conns_per_ip {
                    return false;
                }
                *entry.get_mut() += 1;
                true
            }
            Entry::Vacant(entry) => {
                entry.insert(1);
                true
            }
        }
    }

    pub fn release_ip(&self, ip: IpAddr) {
        let key = normalize_ip_key(ip);
        let mut map = self.ip_conns.lock().expect("ip_conns mutex poisoned");
        if let Entry::Occupied(mut entry) = map.entry(key) {
            if *entry.get() <= 1 {
                entry.remove();
            } else {
                *entry.get_mut() -= 1;
            }
        }
    }

    /// Atomically joins (or creates) a room and returns `(room, new_peer_count)`.
    pub fn join_room(&self, pad_id: &str) -> (Arc<Room>, u32) {
        let mut rooms = self.rooms.lock().expect("rooms mutex poisoned");
        let room = rooms
            .entry(pad_id.to_string())
            .or_insert_with(|| {
                let (tx, _) = broadcast::channel(64);
                Arc::new(Room {
                    tx,
                    peers: AtomicUsize::new(0),
                })
            });
        let count = room.peers.fetch_add(1, Ordering::AcqRel) + 1;
        (Arc::clone(room), count as u32)
    }

    /// Atomically leaves a room, evicting it from RAM when the last peer disconnects.
    /// Returns `(remaining_peers, optional_room_for_broadcast)`.
    pub fn leave_room(&self, pad_id: &str) -> (u32, Option<Arc<Room>>) {
        let mut rooms = self.rooms.lock().expect("rooms mutex poisoned");
        match rooms.entry(pad_id.to_string()) {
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
        self.rooms.lock().expect("rooms mutex poisoned").len()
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
