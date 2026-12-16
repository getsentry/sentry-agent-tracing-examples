use axum::http::request::Parts;
use rmcp::{
    ServerHandler,
    handler::server::{tool::Extension, wrapper::Parameters},
    model::{CallToolResult, ContentBlock, ServerCapabilities, ServerConfig},
    schemars, tool, tool_router,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    },
};
use tokio::io::AsyncReadExt;

#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Order {
    order_id: String,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Package {
    tracking_id: String,
}

#[derive(Clone)]
struct Shipping;

// sentry-manual: mcp-request
fn traced(
    parts: Parts,
    name: &str,
    lookup: impl FnOnce() -> Result<&'static str, &'static str>,
) -> CallToolResult {
    let headers = parts
        .headers
        .iter()
        .filter_map(|(k, v)| Some((k.as_str(), v.to_str().ok()?)));
    let tx = sentry::start_transaction(sentry::TransactionContext::continue_from_headers(
        &format!("tools/call {name}"),
        "mcp.server",
        headers,
    ));
    tx.set_data("mcp.method.name", "tools/call".into());
    tx.set_data("gen_ai.tool.name", name.into());

    let result = match lookup() {
        Ok(text) => CallToolResult::success(vec![ContentBlock::text(text)]),
        Err(text) => {
            tx.set_status(sentry::protocol::SpanStatus::InternalError); // sentry-manual: mcp-request
            tx.set_data("error.type", "tool_error".into()); // sentry-manual: mcp-request
            CallToolResult::error(vec![ContentBlock::text(text)])
        }
    };
    tx.finish(); // sentry-manual: mcp-request
    result
}

#[tool_router]
impl Shipping {
    #[tool(
        name = "getOrder",
        description = "Find an order by its four-digit order ID."
    )]
    fn order(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(order): Parameters<Order>,
    ) -> Result<CallToolResult, rmcp::ErrorData> {
        Ok(traced(parts, "getOrder", || {
            match order.order_id.as_str() {
                "1042" => Ok("Tracking ID: PKG-42"),
                _ => Err("Unknown order"),
            }
        }))
    }

    #[tool(
        name = "trackPackage",
        description = "Locate a shipment by its tracking ID."
    )]
    fn package(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(pkg): Parameters<Package>,
    ) -> Result<CallToolResult, rmcp::ErrorData> {
        Ok(traced(parts, "trackPackage", || {
            match pkg.tracking_id.as_str() {
                "PKG-42" => Ok("PKG-42 reached Toronto"),
                _ => Err("Unknown package"),
            }
        }))
    }
}
#[rmcp::tool_handler]
impl ServerHandler for Shipping {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _guard = sentry::init((
        std::env::var("SENTRY_DSN")?,
        sentry::ClientOptions::default().traces_sample_rate(1.0),
    ));
    let service = StreamableHttpService::new(
        || Ok(Shipping),
        LocalSessionManager::default().into(),
        StreamableHttpServerConfig::default().with_json_response(true),
    );
    let router = axum::Router::new().nest_service("/mcp", service);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    println!("http://{}/mcp", listener.local_addr()?);
    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::io::stdin().read_u8().await;
        })
        .await?;
    Ok(())
}
