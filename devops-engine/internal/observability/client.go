package observability

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	ErrNotConfigured  = errors.New("observability backend is not configured")
	ErrInvalidQuery   = errors.New("observability query is invalid or missing")
	ErrBackendFailed  = errors.New("observability backend request failed")
	ErrAuthRejected   = errors.New("observability backend rejected authentication")
	ErrNotFound       = errors.New("observability resource was not found")
)

const (
	maxResponseBytes = 2 * 1024 * 1024
	defaultWindowMin = 60
	maxWindowMin     = 1440
	maxLogEntries    = 200
	maxTraceItems    = 50
)

type ConfigStatus struct {
	PrometheusConfigured bool   `json:"prometheus_configured"`
	PrometheusURL        string `json:"prometheus_url,omitempty"`
	LokiConfigured       bool   `json:"loki_configured"`
	LokiURL              string `json:"loki_url,omitempty"`
	GrafanaConfigured    bool   `json:"grafana_configured"`
	GrafanaURL           string `json:"grafana_url,omitempty"`
	OtelConfigured       bool   `json:"otel_configured"`
	OtelURL              string `json:"otel_url,omitempty"`
}

type IntegrationStatus struct {
	Name       string `json:"name"`
	Configured bool   `json:"configured"`
	Reachable  bool   `json:"reachable"`
	URL        string `json:"url,omitempty"`
	Message    string `json:"message,omitempty"`
	Error      string `json:"error,omitempty"`
}

type MetricSample struct {
	Timestamp float64 `json:"timestamp"`
	Value     string  `json:"value"`
}

type MetricSeries struct {
	Metric map[string]string `json:"metric"`
	Value  *MetricSample     `json:"value,omitempty"`
	Values []MetricSample    `json:"values,omitempty"`
}

type MetricsQueryResult struct {
	Query      string         `json:"query"`
	Range      bool           `json:"range"`
	ResultType string         `json:"result_type"`
	Series     []MetricSeries `json:"series"`
}

type AlertInfo struct {
	Name        string            `json:"name"`
	State       string            `json:"state"`
	Severity    string            `json:"severity,omitempty"`
	Namespace   string            `json:"namespace,omitempty"`
	Service     string            `json:"service,omitempty"`
	Summary     string            `json:"summary,omitempty"`
	Description string            `json:"description,omitempty"`
	ActiveAt    string            `json:"active_at,omitempty"`
	Labels      map[string]string `json:"labels,omitempty"`
}

type LogEntry struct {
	Timestamp string            `json:"timestamp"`
	Level     string            `json:"level,omitempty"`
	Namespace string            `json:"namespace,omitempty"`
	Service   string            `json:"service,omitempty"`
	Pod       string            `json:"pod,omitempty"`
	Container string            `json:"container,omitempty"`
	Line      string            `json:"line"`
	Labels    map[string]string `json:"labels,omitempty"`
}

type LogQueryResult struct {
	Query   string     `json:"query"`
	Entries []LogEntry `json:"entries"`
}

type GrafanaDashboard struct {
	UID         string   `json:"uid"`
	Title       string   `json:"title"`
	FolderTitle string   `json:"folder_title,omitempty"`
	URL         string   `json:"url,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	IsStarred   bool     `json:"is_starred,omitempty"`
}

type TraceSpanSummary struct {
	TraceID           string  `json:"trace_id"`
	SpanID            string  `json:"span_id"`
	ParentSpanID      string  `json:"parent_span_id,omitempty"`
	OperationName     string  `json:"operation_name"`
	ServiceName       string  `json:"service_name"`
	DurationMs        float64 `json:"duration_ms"`
	StatusCode        string  `json:"status_code,omitempty"`
	StartTimeUnixNano string  `json:"start_time_unix_nano,omitempty"`
}

type TraceSummary struct {
	TraceID       string             `json:"trace_id"`
	RootService   string             `json:"root_service"`
	RootOperation string             `json:"root_operation"`
	DurationMs    float64            `json:"duration_ms"`
	HasError      bool               `json:"has_error"`
	StartTime     string             `json:"start_time,omitempty"`
	SpanCount     int                `json:"span_count"`
	Spans         []TraceSpanSummary `json:"spans,omitempty"`
}

// K8sWorkloadSnapshot mirrors live Kubernetes workload/pod/resource state
// passed from the server so observability correlation has zero circular package deps.
type K8sWorkloadSnapshot struct {
	Kind            string
	Name            string
	Namespace       string
	Status          string
	DesiredReplicas int32
	ReadyReplicas   int32
	Issues          []string
}

type K8sPodSnapshot struct {
	Name        string
	Namespace   string
	Phase       string
	Restarts    int32
	Issues      []string
	CPUMillis   *int64
	MemoryBytes *int64
}

type K8sEventSnapshot struct {
	Namespace  string
	Type       string
	Reason     string
	Message    string
	ObjectKind string
	ObjectName string
	Count      int32
}

type K8sTelemetrySnapshot struct {
	Context          string
	MetricsAvailable bool
	MetricsNote      string
	Workloads        []K8sWorkloadSnapshot
	Pods             []K8sPodSnapshot
	Events           []K8sEventSnapshot
	Error            string
}

type ServiceHealthRow struct {
	Service         string   `json:"service"`
	Namespace       string   `json:"namespace"`
	WorkloadKind    string   `json:"workload_kind,omitempty"`
	Status          string   `json:"status"`
	ReadyReplicas   int32    `json:"ready_replicas"`
	DesiredReplicas int32    `json:"desired_replicas"`
	PodRestarts     int32    `json:"pod_restarts"`
	CPUMillis       *int64   `json:"cpu_millis,omitempty"`
	MemoryBytes     *int64   `json:"memory_bytes,omitempty"`
	ActiveAlerts    int      `json:"active_alerts"`
	LogErrors       int      `json:"log_errors"`
	ErrorTraces     int      `json:"error_traces"`
	AvgLatencyMs    *float64 `json:"avg_latency_ms,omitempty"`
	Signals         []string `json:"signals,omitempty"`
}

type ObservabilityOverview struct {
	KubernetesContext string              `json:"kubernetes_context,omitempty"`
	Namespace         string              `json:"namespace,omitempty"`
	ServiceFilter     string              `json:"service_filter,omitempty"`
	WindowMinutes     int                 `json:"window_minutes"`
	Integrations      []IntegrationStatus `json:"integrations"`
	Services          []ServiceHealthRow  `json:"services"`
	Alerts            []AlertInfo         `json:"alerts"`
	RecentErrorLogs   []LogEntry          `json:"recent_error_logs"`
	RecentTraces      []TraceSummary      `json:"recent_traces"`
	Dashboards        []GrafanaDashboard  `json:"dashboards"`
	Warnings          []string            `json:"warnings,omitempty"`
}

type Client struct {
	httpClient      *http.Client
	prometheusURL   string
	prometheusToken string
	lokiURL         string
	lokiToken       string
	grafanaURL      string
	grafanaToken    string
	otelURL         string
	otelToken       string
}

type Option func(*Client)

func WithHTTPClient(c *http.Client) Option {
	return func(client *Client) {
		if c != nil {
			client.httpClient = c
		}
	}
}

func WithEndpoints(promURL, promToken, lokiURL, lokiToken, grafanaURL, grafanaToken, otelURL, otelToken string) Option {
	return func(client *Client) {
		client.prometheusURL = strings.TrimRight(strings.TrimSpace(promURL), "/")
		client.prometheusToken = strings.TrimSpace(promToken)
		client.lokiURL = strings.TrimRight(strings.TrimSpace(lokiURL), "/")
		client.lokiToken = strings.TrimSpace(lokiToken)
		client.grafanaURL = strings.TrimRight(strings.TrimSpace(grafanaURL), "/")
		client.grafanaToken = strings.TrimSpace(grafanaToken)
		client.otelURL = strings.TrimRight(strings.TrimSpace(otelURL), "/")
		client.otelToken = strings.TrimSpace(otelToken)
	}
}

func NewClientFromEnv(opts ...Option) *Client {
	otelURL := strings.TrimSpace(os.Getenv("OTEL_URL"))
	if otelURL == "" {
		otelURL = strings.TrimSpace(os.Getenv("TEMPO_URL"))
	}
	otelToken := strings.TrimSpace(os.Getenv("OTEL_TOKEN"))
	if otelToken == "" {
		otelToken = strings.TrimSpace(os.Getenv("TEMPO_TOKEN"))
	}

	c := &Client{
		httpClient: &http.Client{
			Timeout: 12 * time.Second,
		},
		prometheusURL:   strings.TrimRight(strings.TrimSpace(os.Getenv("PROMETHEUS_URL")), "/"),
		prometheusToken: strings.TrimSpace(os.Getenv("PROMETHEUS_TOKEN")),
		lokiURL:         strings.TrimRight(strings.TrimSpace(os.Getenv("LOKI_URL")), "/"),
		lokiToken:       strings.TrimSpace(os.Getenv("LOKI_TOKEN")),
		grafanaURL:      strings.TrimRight(strings.TrimSpace(os.Getenv("GRAFANA_URL")), "/"),
		grafanaToken:    strings.TrimSpace(os.Getenv("GRAFANA_TOKEN")),
		otelURL:         strings.TrimRight(otelURL, "/"),
		otelToken:       otelToken,
	}

	for _, opt := range opts {
		if opt != nil {
			opt(c)
		}
	}

	return c
}

func (c *Client) GetConfigStatus() ConfigStatus {
	return ConfigStatus{
		PrometheusConfigured: c.prometheusURL != "",
		PrometheusURL:        c.prometheusURL,
		LokiConfigured:       c.lokiURL != "",
		LokiURL:              c.lokiURL,
		GrafanaConfigured:    c.grafanaURL != "",
		GrafanaURL:           c.grafanaURL,
		OtelConfigured:       c.otelURL != "",
		OtelURL:              c.otelURL,
	}
}

func (c *Client) QueryPrometheus(ctx context.Context, promQL string, useRange bool, windowMinutes int, stepSeconds int) (MetricsQueryResult, error) {
	if c.prometheusURL == "" {
		return MetricsQueryResult{}, fmt.Errorf("%w: set PROMETHEUS_URL in the Go DevOps Engine environment", ErrNotConfigured)
	}
	trimmed := strings.TrimSpace(promQL)
	if trimmed == "" {
		return MetricsQueryResult{}, fmt.Errorf("%w: promQL query is required", ErrInvalidQuery)
	}

	windowMinutes = clampWindow(windowMinutes)
	if stepSeconds <= 0 {
		stepSeconds = max(15, (windowMinutes*60)/60)
	}

	params := url.Values{}
	params.Set("query", trimmed)

	endpointPath := "/api/v1/query"
	if useRange {
		now := time.Now().UTC()
		start := now.Add(-time.Duration(windowMinutes) * time.Minute)
		endpointPath = "/api/v1/query_range"
		params.Set("start", strconv.FormatInt(start.Unix(), 10))
		params.Set("end", strconv.FormatInt(now.Unix(), 10))
		params.Set("step", fmt.Sprintf("%ds", stepSeconds))
	}

	body, err := c.doGET(ctx, c.prometheusURL+endpointPath+"?"+params.Encode(), c.prometheusToken)
	if err != nil {
		return MetricsQueryResult{}, err
	}

	var parsed struct {
		Status string `json:"status"`
		Error  string `json:"error"`
		Data   struct {
			ResultType string `json:"resultType"`
			Result     []struct {
				Metric map[string]string `json:"metric"`
				Value  []any             `json:"value"`
				Values [][]any           `json:"values"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return MetricsQueryResult{}, fmt.Errorf("%w: invalid Prometheus response: %v", ErrBackendFailed, err)
	}
	if parsed.Status != "success" {
		if parsed.Error != "" {
			return MetricsQueryResult{}, fmt.Errorf("%w: %s", ErrBackendFailed, parsed.Error)
		}
		return MetricsQueryResult{}, fmt.Errorf("%w: Prometheus status %q", ErrBackendFailed, parsed.Status)
	}

	series := make([]MetricSeries, 0, len(parsed.Data.Result))
	for _, item := range parsed.Data.Result {
		ms := MetricSeries{
			Metric: item.Metric,
		}
		if sample := parseMetricPair(item.Value); sample != nil {
			ms.Value = sample
		}
		if len(item.Values) > 0 {
			ms.Values = make([]MetricSample, 0, len(item.Values))
			for _, pair := range item.Values {
				if sample := parseMetricPair(pair); sample != nil {
					ms.Values = append(ms.Values, *sample)
				}
			}
		}
		series = append(series, ms)
	}

	return MetricsQueryResult{
		Query:      trimmed,
		Range:      useRange,
		ResultType: parsed.Data.ResultType,
		Series:     series,
	}, nil
}

func (c *Client) ListAlerts(ctx context.Context) ([]AlertInfo, error) {
	if c.prometheusURL == "" {
		return nil, fmt.Errorf("%w: set PROMETHEUS_URL in the Go DevOps Engine environment", ErrNotConfigured)
	}

	body, err := c.doGET(ctx, c.prometheusURL+"/api/v1/alerts", c.prometheusToken)
	if err != nil {
		return nil, err
	}

	var parsed struct {
		Status string `json:"status"`
		Error  string `json:"error"`
		Data   struct {
			Alerts []struct {
				Labels      map[string]string `json:"labels"`
				Annotations map[string]string `json:"annotations"`
				State       string            `json:"state"`
				ActiveAt    string            `json:"activeAt"`
			} `json:"alerts"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("%w: invalid Prometheus alerts payload: %v", ErrBackendFailed, err)
	}
	if parsed.Status != "success" {
		return nil, fmt.Errorf("%w: %s", ErrBackendFailed, parsed.Error)
	}

	alerts := make([]AlertInfo, 0, len(parsed.Data.Alerts))
	for _, item := range parsed.Data.Alerts {
		name := firstNonEmpty(item.Labels["alertname"], "UnnamedAlert")
		namespace := firstNonEmpty(item.Labels["namespace"], item.Labels["exported_namespace"])
		service := firstNonEmpty(item.Labels["service"], item.Labels["app"], item.Labels["deployment"], item.Labels["pod"], item.Labels["job"])
		alerts = append(alerts, AlertInfo{
			Name:        name,
			State:       strings.ToLower(firstNonEmpty(item.State, "firing")),
			Severity:    strings.ToLower(firstNonEmpty(item.Labels["severity"], "warning")),
			Namespace:   namespace,
			Service:     service,
			Summary:     firstNonEmpty(item.Annotations["summary"], item.Annotations["message"]),
			Description: item.Annotations["description"],
			ActiveAt:    item.ActiveAt,
			Labels:      item.Labels,
		})
	}

	sort.Slice(alerts, func(i, j int) bool {
		if alerts[i].State != alerts[j].State {
			return alerts[i].State == "firing"
		}
		return alerts[i].Name < alerts[j].Name
	})

	return alerts, nil
}

func (c *Client) QueryLokiLogs(ctx context.Context, logQL string, limit int, sinceMinutes int) (LogQueryResult, error) {
	if c.lokiURL == "" {
		return LogQueryResult{}, fmt.Errorf("%w: set LOKI_URL in the Go DevOps Engine environment", ErrNotConfigured)
	}
	trimmed := strings.TrimSpace(logQL)
	if trimmed == "" {
		return LogQueryResult{}, fmt.Errorf("%w: LogQL query is required", ErrInvalidQuery)
	}

	if limit <= 0 {
		limit = 50
	}
	if limit > maxLogEntries {
		limit = maxLogEntries
	}
	sinceMinutes = clampWindow(sinceMinutes)

	now := time.Now().UTC()
	start := now.Add(-time.Duration(sinceMinutes) * time.Minute)

	params := url.Values{}
	params.Set("query", trimmed)
	params.Set("limit", strconv.Itoa(limit))
	params.Set("direction", "backward")
	params.Set("start", strconv.FormatInt(start.UnixNano(), 10))
	params.Set("end", strconv.FormatInt(now.UnixNano(), 10))

	body, err := c.doGET(ctx, c.lokiURL+"/loki/api/v1/query_range?"+params.Encode(), c.lokiToken)
	if err != nil {
		return LogQueryResult{}, err
	}

	var parsed struct {
		Status string `json:"status"`
		Data   struct {
			ResultType string `json:"resultType"`
			Result     []struct {
				Stream map[string]string `json:"stream"`
				Values [][]string        `json:"values"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return LogQueryResult{}, fmt.Errorf("%w: invalid Loki response: %v", ErrBackendFailed, err)
	}

	entries := make([]LogEntry, 0, limit)
	for _, stream := range parsed.Data.Result {
		labels := stream.Stream
		ns := firstNonEmpty(labels["namespace"], labels["kubernetes_namespace"])
		svc := firstNonEmpty(labels["service_name"], labels["service"], labels["app"], labels["app_kubernetes_io_name"], labels["deployment"])
		pod := firstNonEmpty(labels["pod"], labels["kubernetes_pod_name"])
		container := firstNonEmpty(labels["container"], labels["container_name"])

		for _, pair := range stream.Values {
			if len(pair) < 2 {
				continue
			}
			ts := formatNanoTimestamp(pair[0])
			line := pair[1]
			level := firstNonEmpty(strings.ToLower(labels["level"]), detectLogLevel(line))
			entries = append(entries, LogEntry{
				Timestamp: ts,
				Level:     level,
				Namespace: ns,
				Service:   svc,
				Pod:       pod,
				Container: container,
				Line:      line,
				Labels:    labels,
			})
		}
	}

	sort.Slice(entries, func(i, j int) bool {
		return entries[i].Timestamp > entries[j].Timestamp
	})
	if len(entries) > limit {
		entries = entries[:limit]
	}

	return LogQueryResult{
		Query:   trimmed,
		Entries: entries,
	}, nil
}

func (c *Client) ListGrafanaDashboards(ctx context.Context, query string) ([]GrafanaDashboard, error) {
	if c.grafanaURL == "" {
		return nil, fmt.Errorf("%w: set GRAFANA_URL in the Go DevOps Engine environment", ErrNotConfigured)
	}

	params := url.Values{}
	params.Set("type", "dash-db")
	params.Set("limit", "40")
	if strings.TrimSpace(query) != "" {
		params.Set("query", strings.TrimSpace(query))
	}

	body, err := c.doGET(ctx, c.grafanaURL+"/api/search?"+params.Encode(), c.grafanaToken)
	if err != nil {
		return nil, err
	}

	var items []struct {
		UID         string   `json:"uid"`
		Title       string   `json:"title"`
		FolderTitle string   `json:"folderTitle"`
		URL         string   `json:"url"`
		Tags        []string `json:"tags"`
		IsStarred   bool     `json:"isStarred"`
	}
	if err := json.Unmarshal(body, &items); err != nil {
		return nil, fmt.Errorf("%w: invalid Grafana search response: %v", ErrBackendFailed, err)
	}

	dashboards := make([]GrafanaDashboard, 0, len(items))
	for _, item := range items {
		fullURL := item.URL
		if strings.HasPrefix(fullURL, "/") {
			fullURL = c.grafanaURL + fullURL
		}
		dashboards = append(dashboards, GrafanaDashboard{
			UID:         item.UID,
			Title:       item.Title,
			FolderTitle: item.FolderTitle,
			URL:         fullURL,
			Tags:        item.Tags,
			IsStarred:   item.IsStarred,
		})
	}

	return dashboards, nil
}

func (c *Client) SearchTraces(ctx context.Context, service string, traceID string, limit int, sinceMinutes int) ([]TraceSummary, error) {
	if c.otelURL == "" {
		return nil, fmt.Errorf("%w: set OTEL_URL or TEMPO_URL in the Go DevOps Engine environment", ErrNotConfigured)
	}

	trimmedTraceID := strings.TrimSpace(traceID)
	if trimmedTraceID != "" {
		trace, err := c.getTraceByID(ctx, trimmedTraceID)
		if err != nil {
			return nil, err
		}
		return []TraceSummary{trace}, nil
	}

	if limit <= 0 {
		limit = 20
	}
	if limit > maxTraceItems {
		limit = maxTraceItems
	}
	sinceMinutes = clampWindow(sinceMinutes)

	now := time.Now().UTC()
	start := now.Add(-time.Duration(sinceMinutes) * time.Minute)

	params := url.Values{}
	params.Set("limit", strconv.Itoa(limit))
	params.Set("start", strconv.FormatInt(start.Unix(), 10))
	params.Set("end", strconv.FormatInt(now.Unix(), 10))
	if svc := strings.TrimSpace(service); svc != "" {
		params.Set("tags", fmt.Sprintf("service.name=%s", svc))
	}

	body, err := c.doGET(ctx, c.otelURL+"/api/search?"+params.Encode(), c.otelToken)
	if err != nil {
		return nil, err
	}

	var parsed struct {
		Traces []struct {
			TraceID           string  `json:"traceID"`
			RootServiceName   string  `json:"rootServiceName"`
			RootTraceName     string  `json:"rootTraceName"`
			StartTimeUnixNano string  `json:"startTimeUnixNano"`
			DurationMs        float64 `json:"durationMs"`
			SpanSets          []struct {
				Spans []struct {
					SpanID            string `json:"spanID"`
					StartTimeUnixNano string `json:"startTimeUnixNano"`
					DurationNanos     string `json:"durationNanos"`
					Attributes        []struct {
						Key   string `json:"key"`
						Value struct {
							StringValue string `json:"stringValue"`
						} `json:"value"`
					} `json:"attributes"`
				} `json:"spans"`
			} `json:"spanSets"`
		} `json:"traces"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("%w: invalid Tempo/OTel search payload: %v", ErrBackendFailed, err)
	}

	result := make([]TraceSummary, 0, len(parsed.Traces))
	for _, item := range parsed.Traces {
		hasError := false
		spanCount := 0
		for _, ss := range item.SpanSets {
			spanCount += len(ss.Spans)
			for _, sp := range ss.Spans {
				for _, attr := range sp.Attributes {
					if (attr.Key == "error" && strings.EqualFold(attr.Value.StringValue, "true")) ||
						(attr.Key == "otel.status_code" && strings.EqualFold(attr.Value.StringValue, "ERROR")) ||
						(attr.Key == "http.status_code" && strings.HasPrefix(attr.Value.StringValue, "5")) {
						hasError = true
					}
				}
			}
		}

		result = append(result, TraceSummary{
			TraceID:       item.TraceID,
			RootService:   firstNonEmpty(item.RootServiceName, strings.TrimSpace(service), "unknown"),
			RootOperation: firstNonEmpty(item.RootTraceName, "root"),
			DurationMs:    item.DurationMs,
			HasError:      hasError,
			StartTime:     formatNanoTimestamp(item.StartTimeUnixNano),
			SpanCount:     spanCount,
		})
	}

	return result, nil
}

func (c *Client) getTraceByID(ctx context.Context, traceID string) (TraceSummary, error) {
	escaped := url.PathEscape(traceID)
	body, err := c.doGET(ctx, c.otelURL+"/api/traces/"+escaped, c.otelToken)
	if err != nil {
		return TraceSummary{}, err
	}

	var parsed struct {
		Batches []struct {
			Resource struct {
				Attributes []struct {
					Key   string `json:"key"`
					Value struct {
						StringValue string `json:"stringValue"`
					} `json:"value"`
				} `json:"attributes"`
			} `json:"resource"`
			ScopeSpans []struct {
				Spans []struct {
					TraceID           string `json:"traceId"`
					SpanID            string `json:"spanId"`
					ParentSpanID      string `json:"parentSpanId"`
					Name              string `json:"name"`
					StartTimeUnixNano string `json:"startTimeUnixNano"`
					EndTimeUnixNano   string `json:"endTimeUnixNano"`
					Status            struct {
						Code    any    `json:"code"`
						Message string `json:"message"`
					} `json:"status"`
				} `json:"spans"`
			} `json:"scopeSpans"`
		} `json:"batches"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return TraceSummary{}, fmt.Errorf("%w: invalid trace detail payload: %v", ErrBackendFailed, err)
	}

	summary := TraceSummary{
		TraceID: traceID,
	}
	var minStart, maxEnd int64

	for _, batch := range parsed.Batches {
		serviceName := "unknown"
		for _, attr := range batch.Resource.Attributes {
			if attr.Key == "service.name" && attr.Value.StringValue != "" {
				serviceName = attr.Value.StringValue
				break
			}
		}

		for _, scope := range batch.ScopeSpans {
			for _, sp := range scope.Spans {
				startNs, _ := strconv.ParseInt(sp.StartTimeUnixNano, 10, 64)
				endNs, _ := strconv.ParseInt(sp.EndTimeUnixNano, 10, 64)
				if minStart == 0 || (startNs > 0 && startNs < minStart) {
					minStart = startNs
				}
				if endNs > maxEnd {
					maxEnd = endNs
				}
				durMs := 0.0
				if endNs > startNs && startNs > 0 {
					durMs = float64(endNs-startNs) / 1e6
				}

				statusStr := fmt.Sprintf("%v", sp.Status.Code)
				isErr := strings.Contains(strings.ToUpper(statusStr), "ERROR") || statusStr == "2"
				if isErr {
					summary.HasError = true
				}
				if sp.ParentSpanID == "" && summary.RootService == "" {
					summary.RootService = serviceName
					summary.RootOperation = sp.Name
				}

				summary.Spans = append(summary.Spans, TraceSpanSummary{
					TraceID:           traceID,
					SpanID:            sp.SpanID,
					ParentSpanID:      sp.ParentSpanID,
					OperationName:     sp.Name,
					ServiceName:       serviceName,
					DurationMs:        durMs,
					StatusCode:        statusStr,
					StartTimeUnixNano: sp.StartTimeUnixNano,
				})
			}
		}
	}

	summary.SpanCount = len(summary.Spans)
	if summary.RootService == "" && len(summary.Spans) > 0 {
		summary.RootService = summary.Spans[0].ServiceName
		summary.RootOperation = summary.Spans[0].OperationName
	}
	if maxEnd > minStart && minStart > 0 {
		summary.DurationMs = float64(maxEnd-minStart) / 1e6
		summary.StartTime = formatNanoTimestamp(strconv.FormatInt(minStart, 10))
	}

	return summary, nil
}

func (c *Client) GetOverview(
	ctx context.Context,
	namespace string,
	serviceFilter string,
	windowMinutes int,
	k8sSnapshot *K8sTelemetrySnapshot,
) ObservabilityOverview {
	windowMinutes = clampWindow(windowMinutes)
	ns := strings.TrimSpace(namespace)
	svcFilter := strings.TrimSpace(serviceFilter)

	overview := ObservabilityOverview{
		Namespace:     ns,
		ServiceFilter: svcFilter,
		WindowMinutes: windowMinutes,
	}
	if k8sSnapshot != nil {
		overview.KubernetesContext = k8sSnapshot.Context
	}

	var (
		promStatus    = IntegrationStatus{Name: "Prometheus", Configured: c.prometheusURL != "", URL: c.prometheusURL}
		lokiStatus    = IntegrationStatus{Name: "Loki", Configured: c.lokiURL != "", URL: c.lokiURL}
		grafanaStatus = IntegrationStatus{Name: "Grafana", Configured: c.grafanaURL != "", URL: c.grafanaURL}
		otelStatus    = IntegrationStatus{Name: "OpenTelemetry", Configured: c.otelURL != "", URL: c.otelURL}

		alerts        = []AlertInfo{}
		logs          = []LogEntry{}
		dashboards    = []GrafanaDashboard{}
		traces        = []TraceSummary{}
		promLatencies = map[string]float64{}
		mu           sync.Mutex
		wg           sync.WaitGroup
	)

	if c.prometheusURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fetchedAlerts, err := c.ListAlerts(ctx)
			var latRes *MetricsQueryResult
			if err == nil {
				// Best-effort optional p95 latency lookup in ms if standard histogram exists.
				latQuery := `histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le, service, namespace)) * 1000`
				if res, latErr := c.QueryPrometheus(ctx, latQuery, false, windowMinutes, 0); latErr == nil {
					latRes = &res
				}
			}

			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				promStatus.Reachable = false
				promStatus.Error = err.Error()
				overview.Warnings = append(overview.Warnings, "Prometheus unreachable: "+err.Error())
				return
			}
			promStatus.Reachable = true
			promStatus.Message = fmt.Sprintf("%d active/pending alerts loaded", len(fetchedAlerts))
			alerts = filterAlerts(fetchedAlerts, ns, svcFilter)

			if latRes != nil {
				for _, s := range latRes.Series {
					if s.Value == nil {
						continue
					}
					val, convErr := strconv.ParseFloat(s.Value.Value, 64)
					if convErr != nil {
						continue
					}
					key := strings.ToLower(firstNonEmpty(s.Metric["service"], s.Metric["app"], s.Metric["job"]))
					if key != "" {
						promLatencies[key] = val
					}
				}
			}
		}()
	} else {
		promStatus.Message = "Set PROMETHEUS_URL to enable PromQL metrics and alerts"
	}

	if c.lokiURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			logQL := buildDefaultErrorLogQL(ns, svcFilter)
			res, err := c.QueryLokiLogs(ctx, logQL, 40, windowMinutes)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				lokiStatus.Reachable = false
				lokiStatus.Error = err.Error()
				overview.Warnings = append(overview.Warnings, "Loki unreachable: "+err.Error())
				return
			}
			lokiStatus.Reachable = true
			lokiStatus.Message = fmt.Sprintf("%d recent log entries queried", len(res.Entries))
			logs = res.Entries
		}()
	} else {
		lokiStatus.Message = "Set LOKI_URL to enable LogQL error stream correlation"
	}

	if c.grafanaURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fetched, err := c.ListGrafanaDashboards(ctx, firstNonEmpty(svcFilter, ns))
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				grafanaStatus.Reachable = false
				grafanaStatus.Error = err.Error()
				overview.Warnings = append(overview.Warnings, "Grafana unreachable: "+err.Error())
				return
			}
			grafanaStatus.Reachable = true
			grafanaStatus.Message = fmt.Sprintf("%d dashboards discovered", len(fetched))
			dashboards = fetched
		}()
	} else {
		grafanaStatus.Message = "Set GRAFANA_URL to discover Grafana dashboards"
	}

	if c.otelURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fetched, err := c.SearchTraces(ctx, svcFilter, "", 20, windowMinutes)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				otelStatus.Reachable = false
				otelStatus.Error = err.Error()
				overview.Warnings = append(overview.Warnings, "OpenTelemetry/Tempo unreachable: "+err.Error())
				return
			}
			otelStatus.Reachable = true
			otelStatus.Message = fmt.Sprintf("%d recent traces retrieved", len(fetched))
			traces = fetched
		}()
	} else {
		otelStatus.Message = "Set OTEL_URL or TEMPO_URL to correlate distributed traces"
	}

	wg.Wait()

	k8sStatus := IntegrationStatus{
		Name:       "Kubernetes Metrics",
		Configured: k8sSnapshot != nil && k8sSnapshot.Context != "",
	}
	if k8sSnapshot != nil {
		if k8sSnapshot.Error != "" {
			k8sStatus.Reachable = false
			k8sStatus.Error = k8sSnapshot.Error
			overview.Warnings = append(overview.Warnings, "Kubernetes correlation: "+k8sSnapshot.Error)
		} else {
			k8sStatus.Reachable = true
			if k8sSnapshot.MetricsAvailable {
				k8sStatus.Message = "Live metrics-server CPU/memory and workload signals active"
			} else {
				k8sStatus.Message = firstNonEmpty(k8sSnapshot.MetricsNote, "Workload, pod, and event signals active (metrics-server unavailable)")
			}
		}
	} else {
		k8sStatus.Message = "Select a Kubernetes context to correlate cluster workloads and events"
	}

	overview.Integrations = []IntegrationStatus{
		k8sStatus,
		promStatus,
		lokiStatus,
		grafanaStatus,
		otelStatus,
	}
	overview.Alerts = alerts
	overview.RecentErrorLogs = logs
	overview.Dashboards = dashboards
	overview.RecentTraces = traces
	overview.Services = correlateServices(ns, svcFilter, k8sSnapshot, alerts, logs, traces, promLatencies)

	return overview
}

func correlateServices(
	nsFilter string,
	svcFilter string,
	k8sSnapshot *K8sTelemetrySnapshot,
	alerts []AlertInfo,
	logs []LogEntry,
	traces []TraceSummary,
	promLatencies map[string]float64,
) []ServiceHealthRow {
	rows := make(map[string]*ServiceHealthRow)
	ensureRow := func(ns, svc, kind string) *ServiceHealthRow {
		nsVal := firstNonEmpty(ns, "default")
		svcVal := firstNonEmpty(svc, "unknown")
		key := nsVal + "/" + svcVal
		if existing, ok := rows[key]; ok {
			if existing.WorkloadKind == "" && kind != "" {
				existing.WorkloadKind = kind
			}
			return existing
		}
		row := &ServiceHealthRow{
			Service:   svcVal,
			Namespace: nsVal,
			WorkloadKind: kind,
			Status:    "healthy",
		}
		rows[key] = row
		return row
	}

	if k8sSnapshot != nil {
		for _, wl := range k8sSnapshot.Workloads {
			if wl.Kind == "ReplicaSet" && wl.DesiredReplicas == 0 && len(wl.Issues) == 0 {
				continue
			}
			if nsFilter != "" && wl.Namespace != nsFilter {
				continue
			}
			if svcFilter != "" && !strings.Contains(strings.ToLower(wl.Name), strings.ToLower(svcFilter)) {
				continue
			}
			row := ensureRow(wl.Namespace, wl.Name, wl.Kind)
			row.DesiredReplicas = wl.DesiredReplicas
			row.ReadyReplicas = wl.ReadyReplicas
			if strings.EqualFold(wl.Status, "Degraded") {
				row.Status = "degraded"
			}
			row.Signals = append(row.Signals, wl.Issues...)
		}

		// Attach pod restarts, issues, and CPU/Memory to matching service rows (prefix match).
		for _, pod := range k8sSnapshot.Pods {
			if nsFilter != "" && pod.Namespace != nsFilter {
				continue
			}
			matched := false
			for _, row := range rows {
				if row.Namespace != pod.Namespace {
					continue
				}
				if pod.Name == row.Service || strings.HasPrefix(pod.Name, row.Service+"-") {
					matched = true
					row.PodRestarts += pod.Restarts
					if pod.CPUMillis != nil {
						prev := int64(0)
						if row.CPUMillis != nil {
							prev = *row.CPUMillis
						}
						total := prev + *pod.CPUMillis
						row.CPUMillis = &total
					}
					if pod.MemoryBytes != nil {
						prev := int64(0)
						if row.MemoryBytes != nil {
							prev = *row.MemoryBytes
						}
						total := prev + *pod.MemoryBytes
						row.MemoryBytes = &total
					}
					if len(pod.Issues) > 0 || pod.Phase == "Failed" {
						row.Status = "unhealthy"
						row.Signals = append(row.Signals, fmt.Sprintf("Pod %s: %s", pod.Name, firstNonEmpty(strings.Join(pod.Issues, "; "), pod.Phase)))
					} else if pod.Restarts >= 3 && row.Status == "healthy" {
						row.Status = "degraded"
						row.Signals = append(row.Signals, fmt.Sprintf("Pod %s has %d restarts", pod.Name, pod.Restarts))
					}
				}
			}
			if !matched && (len(pod.Issues) > 0 || pod.Restarts > 0) && (svcFilter == "" || strings.Contains(strings.ToLower(pod.Name), strings.ToLower(svcFilter))) {
				row := ensureRow(pod.Namespace, pod.Name, "Pod")
				row.PodRestarts += pod.Restarts
				row.CPUMillis = pod.CPUMillis
				row.MemoryBytes = pod.MemoryBytes
				if len(pod.Issues) > 0 || pod.Phase == "Failed" {
					row.Status = "unhealthy"
				} else if pod.Restarts >= 3 {
					row.Status = "degraded"
				}
				row.Signals = append(row.Signals, pod.Issues...)
			}
		}

		for _, ev := range k8sSnapshot.Events {
			if !strings.EqualFold(ev.Type, "Warning") {
				continue
			}
			for _, row := range rows {
				if row.Namespace == ev.Namespace && (ev.ObjectName == row.Service || strings.HasPrefix(ev.ObjectName, row.Service+"-")) {
					row.Signals = append(row.Signals, fmt.Sprintf("K8s Warning %s (%dx): %s", ev.Reason, ev.Count, ev.Message))
				}
			}
		}
	}

	for _, al := range alerts {
		if al.State != "firing" && al.State != "pending" {
			continue
		}
		row := ensureRow(al.Namespace, firstNonEmpty(al.Service, al.Name), "")
		row.ActiveAlerts++
		if al.State == "firing" && (al.Severity == "critical" || al.Severity == "page") {
			row.Status = "unhealthy"
		} else if row.Status == "healthy" {
			row.Status = "degraded"
		}
		row.Signals = append(row.Signals, fmt.Sprintf("Alert %s [%s/%s]: %s", al.Name, al.State, al.Severity, firstNonEmpty(al.Summary, al.Description)))
	}

	for _, entry := range logs {
		if entry.Level != "error" && entry.Level != "fatal" && entry.Level != "critical" {
			continue
		}
		svcName := firstNonEmpty(entry.Service, entry.Pod)
		if svcName == "" {
			continue
		}
		row := findOrCreateByPrefix(rows, ensureRow, firstNonEmpty(entry.Namespace, nsFilter, "default"), svcName)
		row.LogErrors++
		if row.Status == "healthy" {
			row.Status = "degraded"
		}
	}

	for _, tr := range traces {
		if tr.RootService == "" || tr.RootService == "unknown" {
			continue
		}
		row := findOrCreateByPrefix(rows, ensureRow, firstNonEmpty(nsFilter, "default"), tr.RootService)
		if tr.HasError {
			row.ErrorTraces++
			if row.Status == "healthy" {
				row.Status = "degraded"
			}
			row.Signals = append(row.Signals, fmt.Sprintf("Error trace %s (%s, %.1fms)", tr.TraceID, tr.RootOperation, tr.DurationMs))
		}
		if tr.DurationMs > 0 && row.AvgLatencyMs == nil {
			lat := tr.DurationMs
			row.AvgLatencyMs = &lat
		}
	}

	for _, row := range rows {
		if lat, ok := promLatencies[strings.ToLower(row.Service)]; ok {
			val := lat
			row.AvgLatencyMs = &val
		}
		if len(row.Signals) > 6 {
			row.Signals = row.Signals[:6]
		}
	}

	out := make([]ServiceHealthRow, 0, len(rows))
	for _, r := range rows {
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool {
		rank := func(s string) int {
			switch s {
			case "unhealthy":
				return 0
			case "degraded":
				return 1
			default:
				return 2
			}
		}
		if rank(out[i].Status) != rank(out[j].Status) {
			return rank(out[i].Status) < rank(out[j].Status)
		}
		if out[i].ActiveAlerts != out[j].ActiveAlerts {
			return out[i].ActiveAlerts > out[j].ActiveAlerts
		}
		return out[i].Service < out[j].Service
	})

	return out
}

func findOrCreateByPrefix(
	rows map[string]*ServiceHealthRow,
	ensureRow func(ns, svc, kind string) *ServiceHealthRow,
	ns string,
	svc string,
) *ServiceHealthRow {
	lowerSvc := strings.ToLower(svc)
	for _, r := range rows {
		if r.Namespace == ns && (strings.EqualFold(r.Service, svc) || strings.HasPrefix(lowerSvc, strings.ToLower(r.Service)+"-")) {
			return r
		}
	}
	return ensureRow(ns, svc, "")
}

func (c *Client) doGET(ctx context.Context, rawURL string, bearerToken string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidQuery, err)
	}
	req.Header.Set("Accept", "application/json")
	if bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+bearerToken)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBackendFailed, err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBackendFailed, err)
	}

	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return nil, fmt.Errorf("%w (HTTP %d)", ErrAuthRejected, resp.StatusCode)
	case resp.StatusCode == http.StatusNotFound:
		return nil, fmt.Errorf("%w (HTTP 404)", ErrNotFound)
	case resp.StatusCode >= 400:
		msg := strings.TrimSpace(string(body))
		if len(msg) > 220 {
			msg = msg[:220] + "..."
		}
		return nil, fmt.Errorf("%w (HTTP %d): %s", ErrBackendFailed, resp.StatusCode, msg)
	}

	return body, nil
}

func buildDefaultErrorLogQL(namespace, service string) string {
	var selectors []string
	if namespace != "" {
		selectors = append(selectors, fmt.Sprintf(`namespace=%q`, namespace))
	} else {
		selectors = append(selectors, `namespace=~".+"`)
	}
	if service != "" {
		selectors = append(selectors, fmt.Sprintf(`app=~".*%s.*"`, escapeRegexLiteral(service)))
	}
	return fmt.Sprintf(`{%s} |~ "(?i)(error|exception|panic|fatal|oom|timeout)"`, strings.Join(selectors, ","))
}

func escapeRegexLiteral(value string) string {
	replacer := strings.NewReplacer(".", "\\.", "+", "\\+", "*", "\\*", "?", "\\?", "(", "\\(", ")", "\\)", "[", "\\[", "]", "\\]")
	return replacer.Replace(value)
}

func filterAlerts(alerts []AlertInfo, nsFilter, svcFilter string) []AlertInfo {
	if nsFilter == "" && svcFilter == "" {
		return alerts
	}
	out := make([]AlertInfo, 0, len(alerts))
	for _, al := range alerts {
		if nsFilter != "" && al.Namespace != "" && al.Namespace != nsFilter {
			continue
		}
		if svcFilter != "" && al.Service != "" && !strings.Contains(strings.ToLower(al.Service), strings.ToLower(svcFilter)) && !strings.Contains(strings.ToLower(al.Name), strings.ToLower(svcFilter)) {
			continue
		}
		out = append(out, al)
	}
	return out
}

func parseMetricPair(pair []any) *MetricSample {
	if len(pair) != 2 {
		return nil
	}
	ts, ok := pair[0].(float64)
	if !ok {
		return nil
	}
	valStr := fmt.Sprintf("%v", pair[1])
	return &MetricSample{Timestamp: ts, Value: valStr}
}

func clampWindow(minutes int) int {
	if minutes <= 0 {
		return defaultWindowMin
	}
	if minutes > maxWindowMin {
		return maxWindowMin
	}
	return minutes
}

func formatNanoTimestamp(raw string) string {
	ns, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || ns <= 0 {
		return raw
	}
	return time.Unix(0, ns).UTC().Format(time.RFC3339)
}

func detectLogLevel(line string) string {
	lower := strings.ToLower(line)
	switch {
	case strings.Contains(lower, "fatal") || strings.Contains(lower, "panic"):
		return "fatal"
	case strings.Contains(lower, "error") || strings.Contains(lower, "exception") || strings.Contains(lower, "fail"):
		return "error"
	case strings.Contains(lower, "warn"):
		return "warn"
	default:
		return "info"
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
