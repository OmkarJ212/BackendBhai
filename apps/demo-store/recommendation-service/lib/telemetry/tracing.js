"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.initTracing = initTracing;
const sdk_node_1 = require("@opentelemetry/sdk-node");
const exporter_trace_otlp_http_1 = require("@opentelemetry/exporter-trace-otlp-http");
const auto_instrumentations_node_1 = require("@opentelemetry/auto-instrumentations-node");
const resources_1 = require("@opentelemetry/resources");
const semantic_conventions_1 = require("@opentelemetry/semantic-conventions");
let sdkInstance = null;
/**
 * Initializes the OpenTelemetry Node SDK for trace data collection.
 *
 * @param defaultServiceName Service name (e.g. api-gateway, auth-service, order-service, payment-service)
 * @returns The initialized NodeSDK instance
 */
function initTracing(defaultServiceName = 'unknown-service') {
    if (sdkInstance) {
        console.warn('[Tracing] initTracing was called more than once. Returning existing SDK instance.');
        return sdkInstance;
    }
    const serviceName = process.env.SERVICE_NAME || defaultServiceName;
    const rawEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318/v1/traces';
    const normalizedEndpoint = rawEndpoint.replace(/\/+$/, '');
    const httpEndpoint = normalizedEndpoint.endsWith('/v1/traces')
        ? normalizedEndpoint
        : `${normalizedEndpoint}/v1/traces`;
    let traceExporter;
    if (normalizedEndpoint.includes(':4317')) {
        try {
            const { OTLPTraceExporter: OTLPGrpcTraceExporter } = require('@opentelemetry/exporter-trace-otlp-grpc');
            traceExporter = new OTLPGrpcTraceExporter({ url: normalizedEndpoint });
        }
        catch (err) {
            console.warn(`[Tracing] Failed to load gRPC OTLP exporter for "${normalizedEndpoint}" (${err instanceof Error ? err.message : String(err)}). Falling back to HTTP exporter at "${httpEndpoint}".`);
            traceExporter = new exporter_trace_otlp_http_1.OTLPTraceExporter({ url: httpEndpoint });
        }
    }
    else {
        traceExporter = new exporter_trace_otlp_http_1.OTLPTraceExporter({ url: httpEndpoint });
    }
    const resource = new resources_1.Resource({
        [semantic_conventions_1.ATTR_SERVICE_NAME]: serviceName,
        [semantic_conventions_1.ATTR_SERVICE_VERSION]: '1.0.0',
        'deployment.environment': 'hackathon-demo',
    });
    sdkInstance = new sdk_node_1.NodeSDK({
        resource,
        traceExporter,
        instrumentations: [
            (0, auto_instrumentations_node_1.getNodeAutoInstrumentations)({
                '@opentelemetry/instrumentation-express': { enabled: true },
                '@opentelemetry/instrumentation-http': { enabled: true },
                '@opentelemetry/instrumentation-pg': { enabled: true },
                '@opentelemetry/instrumentation-redis': { enabled: true },
                '@opentelemetry/instrumentation-fs': { enabled: false },
            }),
        ],
    });
    try {
        sdkInstance.start();
        console.log(`[Tracing] OpenTelemetry SDK initialized for service "${serviceName}" sending to "${normalizedEndpoint}".`);
    }
    catch (error) {
        console.error(`[Tracing] Error starting OpenTelemetry SDK for service "${serviceName}":`, error);
    }
    let isShuttingDown = false;
    const handleShutdown = async (signal, listener) => {
        if (isShuttingDown) {
            return;
        }
        isShuttingDown = true;
        console.log(`[Tracing] Received ${signal}. Shutting down OpenTelemetry SDK...`);
        const hasOtherListeners = process.listenerCount(signal) > 1;
        if (sdkInstance) {
            let timer;
            try {
                await Promise.race([
                    sdkInstance.shutdown().then(() => {
                        console.log('[Tracing] OpenTelemetry SDK shutdown successfully.');
                    }),
                    new Promise((resolve) => {
                        timer = setTimeout(() => {
                            console.warn('[Tracing] OpenTelemetry SDK shutdown timed out after 3000ms.');
                            resolve();
                        }, 3000);
                        timer.unref?.();
                    })
                ]);
            }
            catch (err) {
                console.error('[Tracing] Error shutting down OpenTelemetry SDK:', err);
            }
            finally {
                if (timer)
                    clearTimeout(timer);
            }
        }
        if (!hasOtherListeners) {
            process.removeListener(signal, listener);
            if (process.platform === 'win32') {
                process.exit(signal === 'SIGINT' ? 130 : 143);
            }
            try {
                process.kill(process.pid, signal);
            }
            catch {
                process.exit(signal === 'SIGINT' ? 130 : 143);
            }
        }
    };
    const onSigterm = () => { void handleShutdown('SIGTERM', onSigterm); };
    const onSigint = () => { void handleShutdown('SIGINT', onSigint); };
    process.on('SIGTERM', onSigterm);
    process.on('SIGINT', onSigint);
    return sdkInstance;
}
//# sourceMappingURL=tracing.js.map