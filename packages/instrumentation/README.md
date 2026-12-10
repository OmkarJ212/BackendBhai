# BackendBhai Request Inspector

Inspect live HTTP requests to your local Node.js backend. BackendBhai starts the System Topology Graph on `127.0.0.1` and prints its URL. Send a request to your app to see the service on the graph. Select a request in the sidebar to highlight its service and see the HTTP status and timing.

## Install from GitHub

From your Node.js app directory, install the published package and wrap your usual start
command. [BackendBhai v0.1.1 release](https://github.com/sameer-codes-ai/BackendBhai/releases/tag/maybeWorking)

```sh
npm install --save-dev "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"
npx backendbhai npm run dev
```

For a plain Node.js entry point, use `npx backendbhai node server.js`. Open the Inspector
URL printed in the terminal and send a request to your app on its usual port.

## Build a tarball from source

With the BackendBhai workspace dependencies installed, run:

```sh
cd packages/instrumentation
npm pack
```

From your Node.js app directory, install the generated tarball and wrap your usual start command:

```sh
npm install --save-dev /path/to/backendbhai-instrument-0.1.1.tgz
npx backendbhai node server.js
```

The inspector shows pending, completed, and aborted HTTP requests, including error status codes. The session keeps the most recent 500 requests in memory. Capture includes the request path and excludes query strings, headers, and bodies. Node.js 20 or newer is required.

## Configuration

### CLI Flags

Pass options before your target command (e.g., `npx backendbhai --port 4500 --open npm run dev`):

| Flag | Purpose |
| --- | --- |
| `-p, --port <port>` | Loopback port for the local inspector (`0`–`65535`) |
| `-s, --service <name>` | Override the service label in request details |
| `--open` | Automatically open the inspector URL in your browser |
| `-v, --version` | Print the `@backendbhai/instrument` version |
| `-h, --help` | Print CLI usage help |

### Environment Variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `BACKENDBHAI_PORT` | Loopback port for the inspector | An available port |
| `BACKENDBHAI_SERVICE_NAME` | Service label in request details | Project package name |
| `BACKENDBHAI_EMBEDDED` | Select local inspection with `true` or OpenTelemetry export with `false` | Local when an OTLP endpoint is absent |

For an existing collector, set `BACKENDBHAI_EMBEDDED=false` and use `OTEL_EXPORTER_OTLP_ENDPOINT` for its base URL or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` for the exact traces URL. This mode uses the package's existing OpenTelemetry instrumentation.

You can also load `require('@backendbhai/instrument')` at the top of a CommonJS entry point. In local mode, this runs the inspector inside the app process. The CLI keeps the inspector in its own process for the lifetime of the wrapped command.

From a source checkout, run `npm test` in `packages/instrumentation` to build the package and exercise the CLI against a local HTTP fixture.
