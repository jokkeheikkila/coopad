use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;

use coopad::db::{backup_database, Db, DEFAULT_MAX_DB_BYTES};
use coopad::{build_router, AppState, DEFAULT_MAX_CONNS_PER_IP, DEFAULT_MAX_PAD_BYTES};

#[tokio::main]
async fn main() {
    let args: Vec<String> = env::args().collect();
    if args.get(1).map(String::as_str) == Some("--backup") {
        let Some(src) = args.get(2) else {
            eprintln!("Usage: coopad --backup <src.db> <dst.db>");
            std::process::exit(2);
        };
        let Some(dst) = args.get(3) else {
            eprintln!("Usage: coopad --backup <src.db> <dst.db>");
            std::process::exit(2);
        };
        if let Err(err) = backup_database(src.as_ref(), dst.as_ref()) {
            eprintln!("Backup failed: {err}");
            std::process::exit(1);
        }
        println!("Backup written to {dst}");
        return;
    }

    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3000);
    let data_dir = env::var("DATA_DIR").unwrap_or_else(|_| "/data".to_string());
    let db_path = PathBuf::from(data_dir).join("coopad.db");
    let max_pad_bytes: usize = env::var("MAX_PAD_BYTES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_MAX_PAD_BYTES);
    let max_conns_per_ip: usize = env::var("MAX_CONNS_PER_IP")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_MAX_CONNS_PER_IP);
    let max_db_bytes: u64 = env::var("MAX_DB_BYTES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_MAX_DB_BYTES);
    let trust_proxy: bool = env::var("TRUST_PROXY")
        .ok()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));

    let db = Db::open_with_max_bytes(&db_path, max_db_bytes).unwrap_or_else(|err| {
        eprintln!("Failed to open database at {}: {err}", db_path.display());
        std::process::exit(1);
    });

    let state = AppState::new(db, max_pad_bytes, max_conns_per_ip).with_trust_proxy(trust_proxy);
    let app = build_router(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|err| {
            eprintln!("Failed to bind {addr}: {err}");
            std::process::exit(1);
        });

    eprintln!(
        "coopad listening on http://{addr} (db: {}, max_pad_bytes: {max_pad_bytes})",
        db_path.display()
    );

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .unwrap_or_else(|err| {
        eprintln!("Server error: {err}");
        std::process::exit(1);
    });
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    eprintln!("Shutting down cleanly...");
}
