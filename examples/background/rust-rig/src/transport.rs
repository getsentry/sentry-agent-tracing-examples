// sentry-manual: provider-status
use opentelemetry::trace::Status;
use rig_core::http_client::{
    self, Bytes, DynHttpClient, HttpClientExt, LazyBody, MultipartForm, Request, Response,
    StreamingResponse,
};
use tracing_opentelemetry::OpenTelemetrySpanExt;

pub struct ModelTransport(pub DynHttpClient);

impl HttpClientExt for ModelTransport {
    fn send(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = http_client::Result<Response<LazyBody>>> + Send + 'static {
        let request = self.0.send(req);
        async move {
            let response = request.await;
            if !matches!(&response, Ok(reply) if reply.status().is_success()) {
                let span = tracing::Span::current();
                span.set_status(Status::error("Model request failed"));
                span.set_attribute("error.type", "provider_error");
            }
            response
        }
    }
    fn send_multipart(
        &self,
        req: Request<MultipartForm>,
    ) -> impl Future<Output = http_client::Result<Response<LazyBody>>> + Send + 'static {
        self.0.send_multipart(req)
    }
    async fn send_streaming(&self, req: Request<Bytes>) -> http_client::Result<StreamingResponse> {
        self.0.send_streaming(req).await
    }
}
// sentry-manual-end
