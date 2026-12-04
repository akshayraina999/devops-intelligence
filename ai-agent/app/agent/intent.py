from app.agent.state import IntentType

_K8S_TROUBLESHOOT_TERMS = (
    "crashloop",
    "crashloopbackoff",
    "imagepull",
    "imagepullbackoff",
    "errimagepull",
    "oomkilled",
    "oom",
    "pending",
    "evicted",
    "failing",
    "failed",
    "error",
    "restart",
    "restarting",
    "unhealthy",
    "notready",
    "probe",
    "liveness",
    "readiness",
    "troubleshoot",
    "debug",
    "investigate",
    "why is",
    "pod logs",
    "logs",
    "events",
)

_K8S_RESOURCE_TERMS = (
    "kubernetes",
    "k8s",
    "pod",
    "pods",
    "node",
    "nodes",
    "namespace",
    "namespaces",
    "deployment",
    "deployments",
    "replicaset",
    "statefulset",
    "daemonset",
    "service",
    "ingress",
    "cluster",
    "minikube",
    "kubectl",
    "container",
)

_IAC_CICD_TERMS = (
    "terraform",
    "helm",
    "dockerfile",
    "docker",
    "argocd",
    "gitops",
    "gitlab",
    "github actions",
    "pipeline",
    "ci/cd",
    "cicd",
    "manifest",
    "yaml",
)

_OBSERVABILITY_TERMS = (
    "prometheus",
    "promql",
    "grafana",
    "loki",
    "logql",
    "opentelemetry",
    "otel",
    "tempo",
    "trace",
    "traces",
    "trace_id",
    "metric",
    "metrics",
    "alert",
    "alerts",
    "alertmanager",
    "latency",
    "error rate",
    "slo",
    "sli",
    "observability",
    "service health",
)


def classify_intent(
    query: str, kubernetes_context: str | None = None
) -> tuple[IntentType, str]:
    """Classify the user's query into a structured DevOps workflow intent."""
    normalized = query.strip().lower()

    has_troubleshoot = any(term in normalized for term in _K8S_TROUBLESHOOT_TERMS)
    has_k8s_resource = any(term in normalized for term in _K8S_RESOURCE_TERMS)

    if has_troubleshoot and (has_k8s_resource or bool(kubernetes_context)):
        return (
            "kubernetes_troubleshooting",
            "Detected Kubernetes failure or troubleshooting keywords.",
        )

    if any(term in normalized for term in _OBSERVABILITY_TERMS):
        return (
            "observability",
            "Detected metrics, logs, tracing, or alerting keywords.",
        )

    if any(term in normalized for term in _IAC_CICD_TERMS):
        return (
            "iac_or_cicd",
            "Detected IaC, Helm, GitOps, or CI/CD pipeline keywords.",
        )

    if has_k8s_resource:
        return (
            "kubernetes_status",
            "Detected Kubernetes cluster or workload inspection keywords.",
        )

    if has_troubleshoot:
        return (
            "kubernetes_troubleshooting",
            "Detected incident or failure investigation phrasing.",
        )

    return (
        "general_devops",
        "No specialized domain signals matched; routing to general DevOps guidance.",
    )
