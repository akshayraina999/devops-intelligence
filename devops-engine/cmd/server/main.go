package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/akshayraina999/devops-intelligence/devops-engine/internal/cicd"
	"github.com/akshayraina999/devops-intelligence/devops-engine/internal/kubernetes"
	"github.com/akshayraina999/devops-intelligence/devops-engine/internal/observability"
	"github.com/akshayraina999/devops-intelligence/devops-engine/internal/security"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	kubeclient "k8s.io/client-go/kubernetes"
)

func main() {
	mux := http.NewServeMux()
	cicdClient := cicd.NewClientFromEnv()
	obsClient := observability.NewClientFromEnv()

	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{
			"status":  "healthy",
			"service": "devops-engine",
		})
	})

	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{
			"status":  "ready",
			"service": "devops-engine",
		})
	})

	// Discover configured Kubernetes contexts.
	mux.HandleFunc("GET /api/v1/clusters/contexts", func(w http.ResponseWriter, r *http.Request) {
		result, err := kubernetes.DiscoverContexts()
		if err != nil {
			log.Printf("Context discovery failed: %v", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{
				"error": "Unable to discover Kubernetes contexts",
			})
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	// Aggregate health and resource summaries across all contexts.
	mux.HandleFunc("GET /api/v1/clusters/status", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
		defer cancel()

		result, err := kubernetes.GetClusterStatuses(ctx)
		if err != nil {
			log.Printf("Cluster status aggregation failed: %v", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{
				"error": "Unable to aggregate Kubernetes cluster status",
			})
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	// Check connectivity for an individual context.
	mux.HandleFunc("GET /api/v1/clusters/{context}/connection", func(w http.ResponseWriter, r *http.Request) {
		contextName := r.PathValue("context")

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.CheckConnectionWithContext(ctx, contextName)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	// Read-only Kubernetes inspection endpoints.
	mux.HandleFunc("GET /api/v1/clusters/{context}/nodes", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.ListNodes(ctx, client)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeSliceResponse(w, r, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/namespaces", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.ListNamespaces(ctx, client)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeSliceResponse(w, r, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/pods", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		namespace := r.URL.Query().Get("namespace")

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.ListPods(ctx, client, namespace)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeSliceResponse(w, r, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/events", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		namespace := r.URL.Query().Get("namespace")

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.ListEvents(ctx, client, namespace)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeSliceResponse(w, r, result)
	})

	registerNamespacedWorkloadRoute(mux, "GET /api/v1/clusters/{context}/deployments", kubernetes.ListDeployments)
	registerNamespacedWorkloadRoute(mux, "GET /api/v1/clusters/{context}/replicasets", kubernetes.ListReplicaSets)
	registerNamespacedWorkloadRoute(mux, "GET /api/v1/clusters/{context}/statefulsets", kubernetes.ListStatefulSets)
	registerNamespacedWorkloadRoute(mux, "GET /api/v1/clusters/{context}/workloads", kubernetes.ListWorkloads)

	mux.HandleFunc("GET /api/v1/clusters/{context}/resources", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		namespace := r.URL.Query().Get("namespace")

		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()

		result, err := kubernetes.GetClusterResources(ctx, client, namespace)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/topology", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		namespace := r.URL.Query().Get("namespace")

		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()

		result, err := kubernetes.GetServiceTopology(ctx, client, namespace)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/namespaces/{namespace}/pods/{pod}", func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.GetPodDetail(
			ctx,
			client,
			r.PathValue("namespace"),
			r.PathValue("pod"),
		)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/clusters/{context}/namespaces/{namespace}/pods/{pod}/logs", func(w http.ResponseWriter, r *http.Request) {
		opts, err := parsePodLogOptions(r)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": err.Error(),
			})
			return
		}

		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := kubernetes.GetPodLogs(
			ctx,
			client,
			r.PathValue("namespace"),
			r.PathValue("pod"),
			opts,
		)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	// Read-only CI/CD inspection endpoints (GitLab & GitHub Actions) + runtime credential sync.
	mux.HandleFunc("GET /api/v1/cicd/config", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, cicdClient.GetConfigStatus())
	})

	mux.HandleFunc("POST /api/v1/cicd/credentials", handleUpsertCicdCredentials(cicdClient))
	mux.HandleFunc("DELETE /api/v1/cicd/credentials", handleDeleteCicdCredentials(cicdClient))

	mux.HandleFunc("GET /api/v1/cicd/pipelines", func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		limit := 20
		if rawLimit := strings.TrimSpace(query.Get("limit")); rawLimit != "" {
			parsed, convErr := strconv.Atoi(rawLimit)
			if convErr != nil || parsed <= 0 {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "limit must be a positive integer"})
				return
			}
			limit = parsed
		}

		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()

		result, err := cicdClient.ListPipelines(ctx, query.Get("provider"), query.Get("project"), limit)
		if err != nil {
			writeCICDError(w, err)
			return
		}

		writeSliceResponse(w, r, result)
	})

	mux.HandleFunc("GET /api/v1/cicd/pipelines/{id}", func(w http.ResponseWriter, r *http.Request) {
		pipelineID, err := cicd.ParsePositiveInt64(r.PathValue("id"))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}

		query := r.URL.Query()
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()

		result, err := cicdClient.GetPipelineDetail(ctx, query.Get("provider"), query.Get("project"), pipelineID)
		if err != nil {
			writeCICDError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/cicd/jobs/{id}/logs", func(w http.ResponseWriter, r *http.Request) {
		jobID, err := cicd.ParsePositiveInt64(r.PathValue("id"))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}

		query := r.URL.Query()
		tailLines := 150
		if rawTail := strings.TrimSpace(query.Get("tail_lines")); rawTail != "" {
			parsed, convErr := strconv.Atoi(rawTail)
			if convErr != nil || parsed <= 0 {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "tail_lines must be a positive integer"})
				return
			}
			tailLines = parsed
		}

		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()

		result, err := cicdClient.GetJobLogs(ctx, query.Get("provider"), query.Get("project"), jobID, tailLines)
		if err != nil {
			writeCICDError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/cicd/insights", func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		limit := 10
		if rawLimit := strings.TrimSpace(query.Get("limit")); rawLimit != "" {
			parsed, convErr := strconv.Atoi(rawLimit)
			if convErr != nil || parsed <= 0 {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "limit must be a positive integer"})
				return
			}
			limit = parsed
		}

		ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
		defer cancel()

		result, err := cicdClient.AnalyzeInsights(ctx, query.Get("provider"), query.Get("project"), limit)
		if err != nil {
			writeCICDError(w, err)
			return
		}

		writeJSON(w, http.StatusOK, result)
	})

	// Read-only Observability endpoints (Prometheus, Loki, Grafana, OpenTelemetry + K8s correlation).
	mux.HandleFunc("GET /api/v1/observability/config", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, obsClient.GetConfigStatus())
	})

	mux.HandleFunc("GET /api/v1/observability/overview", func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		k8sContext := strings.TrimSpace(query.Get("context"))
		namespace := strings.TrimSpace(query.Get("namespace"))
		service := strings.TrimSpace(query.Get("service"))
		windowMin := parseOptionalPositiveInt(query.Get("window_minutes"), 60)

		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()

		var k8sSnapshot *observability.K8sTelemetrySnapshot
		if k8sContext != "" {
			snap := collectK8sTelemetrySnapshot(ctx, k8sContext, namespace)
			k8sSnapshot = &snap
		}

		result := obsClient.GetOverview(ctx, namespace, service, windowMin, k8sSnapshot)
		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/observability/metrics/query", func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		promQL := query.Get("query")
		useRange := strings.EqualFold(strings.TrimSpace(query.Get("range")), "true")
		windowMin := parseOptionalPositiveInt(query.Get("window_minutes"), 60)
		stepSec := parseOptionalPositiveInt(query.Get("step_seconds"), 0)

		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()

		result, err := obsClient.QueryPrometheus(ctx, promQL, useRange, windowMin, stepSec)
		if err != nil {
			writeObservabilityError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/observability/alerts", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()

		result, err := obsClient.ListAlerts(ctx)
		if err != nil {
			writeObservabilityError(w, err)
			return
		}
		writeSliceResponse(w, r, result)
	})

	mux.HandleFunc("GET /api/v1/observability/logs", func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		logQL := strings.TrimSpace(query.Get("query"))
		if logQL == "" {
			ns := strings.TrimSpace(query.Get("namespace"))
			svc := strings.TrimSpace(query.Get("service"))
			if ns != "" && svc != "" {
				logQL = `{namespace="` + ns + `",app=~".*` + svc + `.*"}`
			} else if ns != "" {
				logQL = `{namespace="` + ns + `"}`
			} else {
				logQL = `{namespace=~".+"}`
			}
		}
		limit := parseOptionalPositiveInt(query.Get("limit"), 50)
		sinceMin := parseOptionalPositiveInt(query.Get("since_minutes"), 60)

		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()

		result, err := obsClient.QueryLokiLogs(ctx, logQL, limit, sinceMin)
		if err != nil {
			writeObservabilityError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, result)
	})

	mux.HandleFunc("GET /api/v1/observability/dashboards", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()

		result, err := obsClient.ListGrafanaDashboards(ctx, r.URL.Query().Get("query"))
		if err != nil {
			writeObservabilityError(w, err)
			return
		}
		writeSliceResponse(w, r, result)
	})

	mux.HandleFunc("GET /api/v1/observability/traces", func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		service := strings.TrimSpace(query.Get("service"))
		traceID := strings.TrimSpace(query.Get("trace_id"))
		limit := parseOptionalPositiveInt(query.Get("limit"), 20)
		sinceMin := parseOptionalPositiveInt(query.Get("since_minutes"), 60)

		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()

		result, err := obsClient.SearchTraces(ctx, service, traceID, limit, sinceMin)
		if err != nil {
			writeObservabilityError(w, err)
			return
		}
		writeSliceResponse(w, r, result)
	})

	bindAddr := strings.TrimSpace(os.Getenv("DEVOPS_BIND_ADDR"))
	if bindAddr == "" {
		bindAddr = "127.0.0.1:8080"
	}
	secCfg := security.ConfigFromEnv()

	server := &http.Server{
		Addr:              bindAddr,
		Handler:           security.Wrap(mux, secCfg),
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("DevOps Engine starting on http://%s (api_token_configured=%t rate_limit_rpm=%d)", bindAddr, secCfg.APIToken != "", secCfg.RateLimitRPM)

	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("Server failed: %v", err)
	}
}

type PaginatedResponse[T any] struct {
	Items   []T  `json:"items"`
	Total   int  `json:"total"`
	Limit   int  `json:"limit"`
	Offset  int  `json:"offset"`
	HasMore bool `json:"has_more"`
}

func registerNamespacedWorkloadRoute(
	mux *http.ServeMux,
	pattern string,
	loader func(context.Context, kubeclient.Interface, string) ([]kubernetes.WorkloadInfo, error),
) {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		client, err := kubernetes.NewClientForContext(r.PathValue("context"))
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		namespace := r.URL.Query().Get("namespace")

		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()

		result, err := loader(ctx, client, namespace)
		if err != nil {
			writeKubernetesError(w, err)
			return
		}

		writeSliceResponse(w, r, result)
	})
}

func writeSliceResponse[T any](w http.ResponseWriter, r *http.Request, items []T) {
	query := r.URL.Query()
	rawLimit := strings.TrimSpace(query.Get("limit"))
	rawOffset := strings.TrimSpace(query.Get("offset"))

	if rawLimit == "" && rawOffset == "" {
		writeJSON(w, http.StatusOK, items)
		return
	}

	limit := 50
	if rawLimit != "" {
		parsedLimit, err := strconv.Atoi(rawLimit)
		if err != nil || parsedLimit <= 0 || parsedLimit > 500 {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "limit must be an integer between 1 and 500",
			})
			return
		}
		limit = parsedLimit
	}

	offset := 0
	if rawOffset != "" {
		parsedOffset, err := strconv.Atoi(rawOffset)
		if err != nil || parsedOffset < 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "offset must be a non-negative integer",
			})
			return
		}
		offset = parsedOffset
	}

	total := len(items)
	if offset >= total {
		writeJSON(w, http.StatusOK, PaginatedResponse[T]{
			Items:   []T{},
			Total:   total,
			Limit:   limit,
			Offset:  offset,
			HasMore: false,
		})
		return
	}

	end := offset + limit
	if end > total {
		end = total
	}

	writeJSON(w, http.StatusOK, PaginatedResponse[T]{
		Items:   items[offset:end],
		Total:   total,
		Limit:   limit,
		Offset:  offset,
		HasMore: end < total,
	})
}

func parsePodLogOptions(r *http.Request) (kubernetes.PodLogOptions, error) {
	query := r.URL.Query()
	opts := kubernetes.PodLogOptions{
		Container: strings.TrimSpace(query.Get("container")),
	}

	if rawTail := strings.TrimSpace(query.Get("tail_lines")); rawTail != "" {
		tailLines, err := strconv.ParseInt(rawTail, 10, 64)
		if err != nil || tailLines <= 0 {
			return kubernetes.PodLogOptions{}, errInvalidParam("tail_lines must be a positive integer")
		}
		opts.TailLines = tailLines
	}

	if rawPrevious := strings.TrimSpace(query.Get("previous")); rawPrevious != "" {
		previous, err := strconv.ParseBool(rawPrevious)
		if err != nil {
			return kubernetes.PodLogOptions{}, errInvalidParam("previous must be a boolean")
		}
		opts.Previous = previous
	}

	if rawTimestamps := strings.TrimSpace(query.Get("timestamps")); rawTimestamps != "" {
		timestamps, err := strconv.ParseBool(rawTimestamps)
		if err != nil {
			return kubernetes.PodLogOptions{}, errInvalidParam("timestamps must be a boolean")
		}
		opts.Timestamps = timestamps
	}

	return opts, nil
}

type invalidParamError string

func (e invalidParamError) Error() string {
	return string(e)
}

func errInvalidParam(message string) error {
	return invalidParamError(message)
}

func writeKubernetesError(w http.ResponseWriter, err error) {
	log.Printf("Kubernetes inspection failed: %v", err)

	if errors.Is(err, kubernetes.ErrContextRequired) {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "Kubernetes context is required",
		})
		return
	}

	if errors.Is(err, kubernetes.ErrContextNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error": "Kubernetes context was not found in kubeconfig",
		})
		return
	}

	if errors.Is(err, context.DeadlineExceeded) {
		writeJSON(w, http.StatusGatewayTimeout, map[string]string{
			"error": "Kubernetes API request timed out",
		})
		return
	}

	if apierrors.IsNotFound(err) {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error": "Requested Kubernetes resource was not found",
		})
		return
	}

	if apierrors.IsBadRequest(err) {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": err.Error(),
		})
		return
	}

	if apierrors.IsUnauthorized(err) || apierrors.IsForbidden(err) {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"error": "Kubernetes cluster rejected authorization for this read-only request",
		})
		return
	}

	writeJSON(w, http.StatusBadGateway, map[string]string{
		"error": "Kubernetes inspection request failed",
	})
}

type cicdCredentialRequest struct {
	Provider string `json:"provider"`
	BaseURL  string `json:"base_url"`
	Token    string `json:"token"`
}

func handleUpsertCicdCredentials(cicdClient *cicd.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		var payload cicdCredentialRequest
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "invalid credential JSON payload",
			})
			return
		}
		if strings.TrimSpace(payload.Token) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "token is required",
			})
			return
		}
		if err := cicdClient.SetRuntimeCredential(payload.Provider, payload.BaseURL, payload.Token); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": err.Error(),
			})
			return
		}
		writeJSON(w, http.StatusOK, cicdClient.GetConfigStatus())
	}
}

func handleDeleteCicdCredentials(cicdClient *cicd.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		provider := r.URL.Query().Get("provider")
		if strings.TrimSpace(provider) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "provider query parameter is required",
			})
			return
		}
		if err := cicdClient.ClearRuntimeCredential(provider); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": err.Error(),
			})
			return
		}
		writeJSON(w, http.StatusOK, cicdClient.GetConfigStatus())
	}
}

type cicdErrorResponse struct {
	Error        string `json:"error"`
	Code         string `json:"code"`
	AuthRequired bool   `json:"auth_required"`
	Provider     string `json:"provider,omitempty"`
}

func writeCICDError(w http.ResponseWriter, err error) {
	log.Printf("CI/CD inspection failed: %v", err)

	if errors.Is(err, cicd.ErrProjectRequired) || errors.Is(err, cicd.ErrProviderUnsupported) {
		writeJSON(w, http.StatusBadRequest, cicdErrorResponse{
			Error: err.Error(),
			Code:  "bad_request",
		})
		return
	}

	var apiErr *cicd.APIError
	if errors.As(err, &apiErr) {
		switch apiErr.Kind {
		case "unauthorized":
			writeJSON(w, http.StatusUnauthorized, cicdErrorResponse{
				Error:        apiErr.Error(),
				Code:         "unauthorized",
				AuthRequired: true,
				Provider:     apiErr.Provider,
			})
			return
		case "forbidden":
			writeJSON(w, http.StatusForbidden, cicdErrorResponse{
				Error:        apiErr.Error(),
				Code:         "forbidden",
				AuthRequired: true,
				Provider:     apiErr.Provider,
			})
			return
		case "not_found":
			code := "not_found"
			if !apiErr.HasToken {
				code = "private_or_not_found"
			}
			writeJSON(w, http.StatusNotFound, cicdErrorResponse{
				Error:        apiErr.Error(),
				Code:         code,
				AuthRequired: !apiErr.HasToken,
				Provider:     apiErr.Provider,
			})
			return
		case "rate_limited":
			writeJSON(w, http.StatusTooManyRequests, cicdErrorResponse{
				Error:        apiErr.Error(),
				Code:         "rate_limited",
				AuthRequired: false,
				Provider:     apiErr.Provider,
			})
			return
		case "network", "upstream", "http_error":
			writeJSON(w, http.StatusBadGateway, cicdErrorResponse{
				Error:        apiErr.Error(),
				Code:         apiErr.Kind,
				AuthRequired: false,
				Provider:     apiErr.Provider,
			})
			return
		}
	}

	if errors.Is(err, cicd.ErrResourceNotFound) {
		writeJSON(w, http.StatusNotFound, cicdErrorResponse{
			Error: "Requested CI/CD project, pipeline, or job was not found",
			Code:  "not_found",
		})
		return
	}

	if errors.Is(err, cicd.ErrAuthRejected) {
		writeJSON(w, http.StatusForbidden, cicdErrorResponse{
			Error:        "CI/CD provider rejected authentication; verify server token configuration",
			Code:         "forbidden",
			AuthRequired: true,
		})
		return
	}

	if errors.Is(err, context.DeadlineExceeded) {
		writeJSON(w, http.StatusGatewayTimeout, cicdErrorResponse{
			Error: "CI/CD provider request timed out",
			Code:  "timeout",
		})
		return
	}

	writeJSON(w, http.StatusBadGateway, cicdErrorResponse{
		Error: "CI/CD provider request failed",
		Code:  "upstream",
	})
}

func parseOptionalPositiveInt(raw string, fallback int) int {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(trimmed)
	if err != nil || parsed <= 0 {
		return fallback
	}
	return parsed
}

func collectK8sTelemetrySnapshot(ctx context.Context, k8sContext string, namespace string) observability.K8sTelemetrySnapshot {
	snap := observability.K8sTelemetrySnapshot{Context: k8sContext}
	client, err := kubernetes.NewClientForContext(k8sContext)
	if err != nil {
		snap.Error = err.Error()
		return snap
	}

	var (
		workloads []kubernetes.WorkloadInfo
		pods      []kubernetes.PodInfo
		events    []kubernetes.EventInfo
		resources kubernetes.ClusterResourcesSummary
		wlErr     error
		podsErr   error
		evErr     error
		resErr    error
		wg        sync.WaitGroup
	)

	wg.Add(4)
	go func() {
		defer wg.Done()
		workloads, wlErr = kubernetes.ListWorkloads(ctx, client, namespace)
	}()
	go func() {
		defer wg.Done()
		pods, podsErr = kubernetes.ListPods(ctx, client, namespace)
	}()
	go func() {
		defer wg.Done()
		events, evErr = kubernetes.ListEvents(ctx, client, namespace)
	}()
	go func() {
		defer wg.Done()
		resources, resErr = kubernetes.GetClusterResources(ctx, client, namespace)
	}()
	wg.Wait()

	if wlErr != nil && podsErr != nil {
		snap.Error = podsErr.Error()
		return snap
	}

	podUsageByKey := make(map[string]kubernetes.PodResourceUsage)
	if resErr == nil {
		snap.MetricsAvailable = resources.MetricsAvailable
		snap.MetricsNote = resources.MetricsNote
		for _, pr := range resources.Pods {
			podUsageByKey[pr.Namespace+"/"+pr.Name] = pr
		}
	}

	if wlErr == nil {
		for _, w := range workloads {
			snap.Workloads = append(snap.Workloads, observability.K8sWorkloadSnapshot{
				Kind:            w.Kind,
				Name:            w.Name,
				Namespace:       w.Namespace,
				Status:          w.Status,
				DesiredReplicas: w.DesiredReplicas,
				ReadyReplicas:   w.ReadyReplicas,
				Issues:          w.Issues,
			})
		}
	}

	if podsErr == nil {
		for _, p := range pods {
			item := observability.K8sPodSnapshot{
				Name:      p.Name,
				Namespace: p.Namespace,
				Phase:     p.Phase,
				Restarts:  p.Restarts,
				Issues:    p.Issues,
			}
			if pr, ok := podUsageByKey[p.Namespace+"/"+p.Name]; ok {
				item.CPUMillis = pr.CPUUsageMillis
				item.MemoryBytes = pr.MemoryUsageBytes
			}
			snap.Pods = append(snap.Pods, item)
		}
	}

	if evErr == nil {
		for _, e := range events {
			snap.Events = append(snap.Events, observability.K8sEventSnapshot{
				Namespace:  e.Namespace,
				Type:       e.Type,
				Reason:     e.Reason,
				Message:    e.Message,
				ObjectKind: e.ObjectKind,
				ObjectName: e.ObjectName,
				Count:      e.Count,
			})
		}
	}

	return snap
}

func writeObservabilityError(w http.ResponseWriter, err error) {
	log.Printf("Observability query failed: %v", err)

	if errors.Is(err, observability.ErrNotConfigured) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": err.Error(),
		})
		return
	}

	if errors.Is(err, observability.ErrInvalidQuery) {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": err.Error(),
		})
		return
	}

	if errors.Is(err, observability.ErrAuthRejected) {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"error": "Observability backend rejected authentication; verify server token configuration",
		})
		return
	}

	if errors.Is(err, observability.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error": "Requested observability resource or trace was not found",
		})
		return
	}

	if errors.Is(err, context.DeadlineExceeded) {
		writeJSON(w, http.StatusGatewayTimeout, map[string]string{
			"error": "Observability backend request timed out",
		})
		return
	}

	writeJSON(w, http.StatusBadGateway, map[string]string{
		"error": err.Error(),
	})
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)

	if err := json.NewEncoder(w).Encode(data); err != nil {
		log.Printf("JSON response encoding failed: %v", err)
	}
}
