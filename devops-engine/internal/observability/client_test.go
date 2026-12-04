package observability

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type muxRoundTripper struct {
	handler http.Handler
}

func (m *muxRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	m.handler.ServeHTTP(rec, req)
	return rec.Result(), nil
}

func int64Ptr(v int64) *int64 {
	return &v
}

func TestObservabilityBackendsAndCorrelation(t *testing.T) {
	mux := http.NewServeMux()

	mux.HandleFunc("/prom/api/v1/alerts", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer prom-secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status": "success",
			"data": map[string]any{
				"alerts": []map[string]any{
					{
						"labels": map[string]string{
							"alertname": "HighErrorRate",
							"severity":  "critical",
							"namespace": "payments",
							"service":   "payments-api",
						},
						"annotations": map[string]string{
							"summary": "5xx error rate above 5% on payments-api",
						},
						"state":    "firing",
						"activeAt": "2026-12-03T15:00:00Z",
					},
				},
			},
		})
	})

	mux.HandleFunc("/prom/api/v1/query", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status": "success",
			"data": map[string]any{
				"resultType": "vector",
				"result": []map[string]any{
					{
						"metric": map[string]string{
							"service":   "payments-api",
							"namespace": "payments",
						},
						"value": []any{1733238000.0, "245.5"},
					},
				},
			},
		})
	})

	mux.HandleFunc("/prom/api/v1/query_range", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status": "success",
			"data": map[string]any{
				"resultType": "matrix",
				"result": []map[string]any{
					{
						"metric": map[string]string{"job": "payments-api"},
						"values": [][]any{
							{1733237940.0, "120.0"},
							{1733238000.0, "245.5"},
						},
					},
				},
			},
		})
	})

	mux.HandleFunc("/loki/loki/api/v1/query_range", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status": "success",
			"data": map[string]any{
				"resultType": "streams",
				"result": []map[string]any{
					{
						"stream": map[string]string{
							"namespace": "payments",
							"app":       "payments-api",
							"pod":       "payments-api-7b9d-xyz",
						},
						"values": [][]string{
							{"1733238000000000000", "ERROR connection timeout talking to postgres"},
						},
					},
				},
			},
		})
	})

	mux.HandleFunc("/grafana/api/search", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{
				"uid":         "k8s-payments",
				"title":       "Payments Service Golden Signals",
				"folderTitle": "Production",
				"url":         "/d/k8s-payments/payments-golden-signals",
				"tags":        []string{"prometheus", "payments"},
				"isStarred":   true,
			},
		})
	})

	mux.HandleFunc("/tempo/api/search", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"traces": []map[string]any{
				{
					"traceID":           "abc123trace",
					"rootServiceName":   "payments-api",
					"rootTraceName":     "POST /v1/charge",
					"startTimeUnixNano": "1733238000000000000",
					"durationMs":        412.4,
					"spanSets": []map[string]any{
						{
							"spans": []map[string]any{
								{
									"spanID":            "span-1",
									"startTimeUnixNano": "1733238000000000000",
									"durationNanos":     "412400000",
									"attributes": []map[string]any{
										{
											"key":   "http.status_code",
											"value": map[string]string{"stringValue": "500"},
										},
									},
								},
							},
						},
					},
				},
			},
		})
	})

	mux.HandleFunc("/tempo/api/traces/abc123trace", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"batches": []map[string]any{
				{
					"resource": map[string]any{
						"attributes": []map[string]any{
							{"key": "service.name", "value": map[string]string{"stringValue": "payments-api"}},
						},
					},
					"scopeSpans": []map[string]any{
						{
							"spans": []map[string]any{
								{
									"traceId":           "abc123trace",
									"spanId":            "span-1",
									"name":              "POST /v1/charge",
									"startTimeUnixNano": "1733238000000000000",
									"endTimeUnixNano":   "1733238412000000000",
									"status":            map[string]any{"code": "STATUS_CODE_ERROR"},
								},
							},
						},
					},
				},
			},
		})
	})

	client := NewClientFromEnv(
		WithHTTPClient(&http.Client{Transport: &muxRoundTripper{handler: mux}}),
		WithEndpoints(
			"http://mock.local/prom", "prom-secret",
			"http://mock.local/loki", "",
			"http://mock.local/grafana", "",
			"http://mock.local/tempo", "",
		),
	)

	cfg := client.GetConfigStatus()
	if !cfg.PrometheusConfigured || !cfg.LokiConfigured || !cfg.GrafanaConfigured || !cfg.OtelConfigured {
		t.Fatalf("expected all backends configured: %+v", cfg)
	}

	ctx := context.Background()

	promRange, err := client.QueryPrometheus(ctx, "up", true, 30, 60)
	if err != nil || len(promRange.Series) != 1 || len(promRange.Series[0].Values) != 2 {
		t.Fatalf("unexpected Prometheus range result: err=%v res=%+v", err, promRange)
	}

	logs, err := client.QueryLokiLogs(ctx, `{namespace="payments"}`, 10, 60)
	if err != nil || len(logs.Entries) != 1 || logs.Entries[0].Level != "error" {
		t.Fatalf("unexpected Loki logs: err=%v logs=%+v", err, logs)
	}

	traces, err := client.SearchTraces(ctx, "", "abc123trace", 5, 60)
	if err != nil || len(traces) != 1 || !traces[0].HasError || len(traces[0].Spans) != 1 {
		t.Fatalf("unexpected trace detail: err=%v traces=%+v", err, traces)
	}

	snapshot := &K8sTelemetrySnapshot{
		Context:          "prod-eu",
		MetricsAvailable: true,
		Workloads: []K8sWorkloadSnapshot{
			{
				Kind:            "Deployment",
				Name:            "payments-api",
				Namespace:       "payments",
				Status:          "Degraded",
				DesiredReplicas: 2,
				ReadyReplicas:   1,
				Issues:          []string{"Ready replicas 1/2"},
			},
		},
		Pods: []K8sPodSnapshot{
			{
				Name:        "payments-api-7b9d-xyz",
				Namespace:   "payments",
				Phase:       "Running",
				Restarts:    4,
				CPUMillis:   int64Ptr(180),
				MemoryBytes: int64Ptr(268435456),
			},
		},
		Events: []K8sEventSnapshot{
			{
				Namespace:  "payments",
				Type:       "Warning",
				Reason:     "BackOff",
				Message:    "Back-off restarting failed container",
				ObjectKind: "Pod",
				ObjectName: "payments-api-7b9d-xyz",
				Count:      4,
			},
		},
	}

	overview := client.GetOverview(ctx, "payments", "", 60, snapshot)
	if len(overview.Warnings) != 0 {
		t.Fatalf("expected no warnings, got %+v", overview.Warnings)
	}
	if len(overview.Dashboards) != 1 || !strings.HasPrefix(overview.Dashboards[0].URL, "http://mock.local/grafana/d/") {
		t.Fatalf("expected resolved Grafana dashboard URL, got %+v", overview.Dashboards)
	}
	if len(overview.Services) != 1 {
		t.Fatalf("expected 1 correlated service row, got %+v", overview.Services)
	}

	svc := overview.Services[0]
	if svc.Service != "payments-api" || svc.Status != "unhealthy" || svc.ActiveAlerts != 1 || svc.LogErrors != 1 || svc.ErrorTraces != 1 || svc.PodRestarts != 4 {
		t.Fatalf("unexpected correlated service health row: %+v", svc)
	}
	if svc.AvgLatencyMs == nil || *svc.AvgLatencyMs != 245.5 {
		t.Fatalf("expected Prometheus latency 245.5ms, got %v", svc.AvgLatencyMs)
	}
}

func TestObservabilityUnconfiguredAndErrors(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/prom/api/v1/alerts", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	})

	unconfigured := NewClientFromEnv(WithEndpoints("", "", "", "", "", "", "", ""))
	if _, err := unconfigured.QueryPrometheus(context.Background(), "up", false, 15, 15); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("expected ErrNotConfigured, got %v", err)
	}

	overview := unconfigured.GetOverview(context.Background(), "", "", 30, nil)
	if len(overview.Integrations) != 5 {
		t.Fatalf("expected 5 integration rows, got %d", len(overview.Integrations))
	}

	forbiddenClient := NewClientFromEnv(
		WithHTTPClient(&http.Client{Transport: &muxRoundTripper{handler: mux}}),
		WithEndpoints("http://mock.local/prom", "bad-token", "", "", "", "", "", ""),
	)
	if _, err := forbiddenClient.ListAlerts(context.Background()); !errors.Is(err, ErrAuthRejected) {
		t.Fatalf("expected ErrAuthRejected, got %v", err)
	}

	degradedOverview := forbiddenClient.GetOverview(context.Background(), "", "", 30, nil)
	if len(degradedOverview.Warnings) == 0 {
		t.Fatalf("expected warning when Prometheus rejects auth")
	}
}
