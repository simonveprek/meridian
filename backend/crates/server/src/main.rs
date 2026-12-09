//! CASCADE backend server.
//!
//! Commands:
//! - `cascade-server` / `cascade-server serve`: run the HTTP API.
//! - `cascade-server export-contract [dir]`: write `openapi.json` and `mock-replay.json`.

use std::path::PathBuf;

use cascade_server::{contract, serve};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        None | Some("serve") => serve().await,
        Some("export-contract") => {
            let dir = args
                .get(2)
                .map_or_else(|| PathBuf::from("../shared"), PathBuf::from);
            contract::export(&dir).await?;
            #[allow(clippy::print_stderr)]
            {
                eprintln!("wrote {}/openapi.json and mock-replay.json", dir.display());
            }
            Ok(())
        }
        Some(other) => {
            anyhow::bail!("unknown command '{other}' (expected: serve | export-contract [dir])")
        }
    }
}
