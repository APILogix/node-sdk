# Deployment labels

After `await init()`, inspect the labels with `getResourceContext()`. The SDK attaches shared resource attributes to outgoing batches. Deployment labels do not select the authenticated project.

| Runtime | Examples of detected inputs |
| --- | --- |
| AWS Lambda | `AWS_LAMBDA_FUNCTION_NAME`, `AWS_REGION` |
| ECS and Fargate | `ECS_CONTAINER_METADATA_URI_V4`, `AWS_EXECUTION_ENV`, `AWS_REGION` |
| Google Cloud | `K_SERVICE`, `FUNCTION_TARGET`, `GOOGLE_CLOUD_REGION`, `CLOUD_RUN_REGION` |
| Azure | `FUNCTIONS_WORKER_RUNTIME`, `WEBSITE_SITE_NAME`, `REGION_NAME`, `AZURE_REGION` |
| Other Node hosts | `NODE_ENV`, `LYNKTRACE_REGION`, `LYNKTRACE_SERVER_NAME`, `OTEL_SERVICE_NAME` |

Explicit `environment`, `region` and `serverName` override corresponding `resourceAttributes`. These options take precedence over environment labels and automatic detection. Use `resourceDetection: { cloudMetadata: false }` in `init` to disable cloud metadata requests. Environment detection still works.

Use low-cardinality labels such as service name, version and region. Keep keys and customer data out of labels. The resource sanitizer accepts up to 64 scalar attributes with a combined 16 KiB key and value budget. It skips oversized strings, credential-like values, accessors and unsupported types.

[Back to setup](./Readme.md)
