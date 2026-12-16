mod transport; // sentry-manual: provider-status
use opentelemetry::trace::TracerProvider;
use opentelemetry_otlp::SpanExporter;
use opentelemetry_sdk::trace::SdkTracerProvider;
use rig_agent::prelude::*;
use rig_core::{
    providers::openai::{OpenAIConfig, wire::OPENROUTER},
    tool::ToolContext,
};
use serde_json::json;
use std::{
    env,
    fs::OpenOptions,
    io::Write,
    process::ExitCode,
    sync::{Arc, Mutex},
};
use tracing::Instrument;
use tracing_opentelemetry::OpenTelemetrySpanExt; // sentry-manual: job-root
use tracing_subscriber::prelude::*;

#[derive(serde::Deserialize)]
struct Item {
    sku: String,
}

#[derive(Clone, Default)]
struct Locator(Arc<Mutex<Vec<(String, bool)>>>);
impl Tool for Locator {
    const NAME: &'static str = "locate";
    type Error = std::io::Error;
    type Args = Item;
    type Output = String;
    fn description(&self) -> String {
        "Locate the warehouse bin for one SKU.".into()
    }
    fn parameters(&self) -> serde_json::Value {
        json!({"type":"object","properties":{"sku":{"type":"string"}},"required":["sku"]})
    }
    async fn call(&self, _: &mut ToolContext, item: Item) -> Result<String, Self::Error> {
        let result = match item.sku.as_str() {
            "A12" => Ok("Bay 8".into()),
            "B14" => Ok("Bay 1".into()),
            _ => Err(std::io::Error::other("unknown SKU")),
        };
        self.0.lock().unwrap().push((item.sku, result.is_err()));
        result
    }
}

type ResultBox<T> = Result<T, Box<dyn std::error::Error>>;
async fn dispatch(sku: &str) -> ResultBox<()> {
    let base = env::var("MODEL_BASE_URL").unwrap_or_else(|_| "https://openrouter.ai/api/v1".into());
    let client = OpenAIConfig::with_key(&OPENROUTER, env::var("OPENROUTER_API_KEY")?)
        .with_base_url(base)
        .connect(transport::ModelTransport(rig_reqwest::shared())); // sentry-manual: provider-status
    let tool = Locator::default();
    let agent = AgentBuilder::new(client.chat("anthropic/claude-haiku-5.5"))
        .name("dispatch")
        .preamble(concat!(
            "Call locate exactly once with the SKU and report the bin. ",
            "If it fails say not found. Do not repeat contact or payment details."
        ))
        .tool(tool.clone())
        .default_max_turns(2)
        .additional_params(json!({"provider":{"data_collection":"deny"}}))
        .record_content_telemetry(env::var("LOCAL_REDACTION").as_deref() == Ok("1")) // sentry-manual: redaction
        .build();
    let prompt = format!(
        "Find SKU {sku} for jane.doe@example.com, phone 415-555-0132, test card 4242 4242 4242 4242."
    );
    // sentry-manual: job-root
    let run = tracing::info_span!(
        "dispatch",
        gen_ai.operation.name = "invoke_agent",
        gen_ai.agent.name = "dispatch"
    );

    let answer = async { agent.prompt(prompt).await }
        .instrument(run.clone())
        .await
        .inspect_err(|_| run.set_status(opentelemetry::trace::Status::error("Dispatch failed")))?; // sentry-manual: job-root
    let called = tool.0.lock().unwrap();
    let [(requested, failed)] = called.as_slice() else {
        return Err("Expected exactly one locate call".into());
    };
    if requested != sku || *failed != (sku == "X99") {
        return Err("Expected a single lookup of the requested item".into());
    }
    if answer.output().trim().is_empty() {
        return Err("Empty answer".into());
    }
    println!("{sku}: {}", answer.output());
    if let Ok(file) = env::var("CHECKER_EVIDENCE_FILE") {
        let record = json!({
            "kind": "task", "agents": ["dispatch"],
            "tools": [{"name": "locate", "failed": failed}]
        });
        writeln!(
            OpenOptions::new().append(true).create(true).open(file)?,
            "{record}"
        )?;
    }
    Ok(())
}

async fn run_jobs() -> ResultBox<()> {
    for sku in env::args().skip(1) {
        let root = tracing::info_span!("warehouse dispatch", sentry.op = "cli"); // sentry-manual: job-root
        dispatch(&sku)
            .instrument(root.clone())
            .await
            .inspect_err(|_| root.set_status(opentelemetry::trace::Status::error("Job failed")))?; // sentry-manual: job-root
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ResultBox<ExitCode> {
    let _guard = sentry::init((
        env::var("SENTRY_DSN")?,
        sentry::ClientOptions::default().traces_sample_rate(1.0),
    ));
    let exporter = SpanExporter::builder().with_http().build()?;
    let provider = SdkTracerProvider::builder()
        .with_batch_exporter(exporter)
        .build();
    let layer = tracing_opentelemetry::layer()
        .with_location(false)
        .with_tracer(provider.tracer("dispatch"));
    tracing_subscriber::registry()
        .with(layer.with_filter(tracing_subscriber::filter::filter_fn(|meta| meta.is_span()))) // sentry-manual: redaction
        .init();
    let result = run_jobs().await;
    let shutdown = provider.shutdown();
    if let Err(err) = result {
        let Some(prompt) = err.downcast_ref::<PromptError>() else {
            return Err(err);
        };
        if let Some(status) = prompt.provider_response_status() {
            eprintln!("Model request failed with HTTP {status}");
            return Ok(ExitCode::from(2));
        }
        let kind = match prompt {
            PromptError::Report(report) => report.kind.code(),
            PromptError::Provider(cause) => cause.kind().code(),
            _ => "agent",
        };
        eprintln!("Dispatch failed ({kind})");
        return Ok(ExitCode::FAILURE);
    }
    shutdown?;
    Ok(ExitCode::SUCCESS)
}
