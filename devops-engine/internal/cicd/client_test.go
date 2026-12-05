package cicd

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

type muxRoundTripper struct {
	handler http.Handler
}

func (m muxRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	m.handler.ServeHTTP(rec, req)
	return rec.Result(), nil
}

func TestGitLabPipelinesInsightsAndJobLogs(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v4/projects/acme%2Fpayments/pipelines", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != "gl-secret-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode([]gitLabPipelineDTO{
			{ID: 102, IID: 12, Status: "failed", Ref: "main", SHA: "abc1234", Source: "push"},
			{ID: 101, IID: 11, Status: "failed", Ref: "main", SHA: "def5678", Source: "push"},
			{ID: 100, IID: 10, Status: "success", Ref: "main", SHA: "1112223", Source: "push"},
		})
	})

	mux.HandleFunc("GET /api/v4/projects/acme%2Fpayments/pipelines/102", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(gitLabPipelineDTO{
			ID: 102, IID: 12, Status: "failed", Ref: "main", SHA: "abc1234",
		})
	})
	mux.HandleFunc("GET /api/v4/projects/acme%2Fpayments/pipelines/102/jobs", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]gitLabJobDTO{
			{ID: 501, Name: "build", Stage: "build", Status: "success"},
			{ID: 502, Name: "unit-tests", Stage: "test", Status: "failed", FailureReason: "script_failure"},
		})
	})
	mux.HandleFunc("GET /api/v4/projects/acme%2Fpayments/pipelines/101", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(gitLabPipelineDTO{
			ID: 101, IID: 11, Status: "failed", Ref: "main", SHA: "def5678",
		})
	})
	mux.HandleFunc("GET /api/v4/projects/acme%2Fpayments/pipelines/101/jobs", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]gitLabJobDTO{
			{ID: 402, Name: "unit-tests", Stage: "test", Status: "failed", FailureReason: "script_failure"},
		})
	})
	mux.HandleFunc("GET /api/v4/projects/acme%2Fpayments/jobs/502/trace", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("line1\nline2\nFAIL: assertion failed\nexit code 1\n"))
	})

	client := &Client{
		httpClient:           &http.Client{Transport: muxRoundTripper{handler: mux}},
		gitLabBaseURL:        "https://gitlab.example.local",
		gitLabToken:          "gl-secret-token",
		gitLabDefaultProject: "acme/payments",
	}

	status := client.GetConfigStatus()
	if !status.GitLabConfigured || status.GitLabDefaultProject != "acme/payments" {
		t.Fatalf("unexpected config status: %+v", status)
	}

	insights, err := client.AnalyzeInsights(context.Background(), "gitlab", "", 10)
	if err != nil {
		t.Fatalf("AnalyzeInsights failed: %v", err)
	}
	if insights.TotalPipelines != 3 || insights.FailedPipelines != 2 {
		t.Fatalf("unexpected insights counts: %+v", insights)
	}
	if len(insights.RecurringFailures) != 1 || insights.RecurringFailures[0].JobName != "unit-tests" || insights.RecurringFailures[0].FailureCount != 2 {
		t.Fatalf("expected recurring unit-tests failure count 2, got %+v", insights.RecurringFailures)
	}

	logs, err := client.GetJobLogs(context.Background(), "gitlab", "acme/payments", 502, 2)
	if err != nil {
		t.Fatalf("GetJobLogs failed: %v", err)
	}
	if logs.LineCount != 2 || logs.Logs != "FAIL: assertion failed\nexit code 1" {
		t.Fatalf("unexpected tailed logs: %+v", logs)
	}
}

func TestGitHubActionsAndErrors(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /repos/acme/web/actions/runs", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(gitHubRunsResponse{
			WorkflowRuns: []gitHubRunDTO{
				{ID: 9001, RunNumber: 42, Status: "completed", Conclusion: "failure", HeadBranch: "main", HeadSHA: "123456"},
			},
		})
	})
	mux.HandleFunc("GET /repos/acme/web/actions/runs/9001", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(gitHubRunDTO{
			ID: 9001, RunNumber: 42, Status: "completed", Conclusion: "failure", HeadBranch: "main", HeadSHA: "123456",
		})
	})
	mux.HandleFunc("GET /repos/acme/web/actions/runs/9001/jobs", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(gitHubJobsResponse{
			Jobs: []gitHubJobDTO{
				{ID: 77, Name: "deploy", Status: "completed", Conclusion: "failure"},
			},
		})
	})

	client := &Client{
		httpClient:    &http.Client{Transport: muxRoundTripper{handler: mux}},
		gitHubBaseURL: "https://api.github.example.local",
	}

	detail, err := client.GetPipelineDetail(context.Background(), "github", "acme/web", 9001)
	if err != nil {
		t.Fatalf("GetPipelineDetail failed: %v", err)
	}
	if detail.Pipeline.Status != "failure" || len(detail.FailedJobs) != 1 || detail.FailedJobs[0].Name != "deploy" {
		t.Fatalf("unexpected github detail: %+v", detail)
	}

	_, err = client.ListPipelines(context.Background(), "gitlab", "", 10)
	if !errors.Is(err, ErrProjectRequired) {
		t.Fatalf("expected ErrProjectRequired, got %v", err)
	}
}

func TestProjectURLNormalization(t *testing.T) {
	c := &Client{}

	cases := []struct {
		provider string
		input    string
		want     string
	}{
		{"github", "https://github.com/fastapi/fastapi", "fastapi/fastapi"},
		{"github", "https://github.com/fastapi/fastapi/", "fastapi/fastapi"},
		{"github", "https://github.com/fastapi/fastapi/actions", "fastapi/fastapi"},
		{"github", "https://github.com/fastapi/fastapi.git", "fastapi/fastapi"},
		{"github", "git@github.com:fastapi/fastapi.git", "fastapi/fastapi"},
		{"github", "fastapi/fastapi", "fastapi/fastapi"},
		{"gitlab", "https://gitlab.com/gitlab-org/gitlab-runner", "gitlab-org/gitlab-runner"},
		{"gitlab", "https://gitlab.com/group/sub/app/-/pipelines", "group/sub/app"},
		{"gitlab", "123456", "123456"},
	}

	for _, tc := range cases {
		_, got, err := c.ResolveProviderAndProject(tc.provider, tc.input)
		if err != nil {
			t.Fatalf("ResolveProviderAndProject(%q, %q) unexpected error: %v", tc.provider, tc.input, err)
		}
		if got != tc.want {
			t.Fatalf("ResolveProviderAndProject(%q, %q) = %q, want %q", tc.provider, tc.input, got, tc.want)
		}
	}
}

func TestRuntimeCredentialsAndGitHubEnterpriseBaseURL(t *testing.T) {
	var seenAuth string
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v3/repos/acme/private-app/actions/runs", func(w http.ResponseWriter, r *http.Request) {
		seenAuth = r.Header.Get("Authorization")
		_ = json.NewEncoder(w).Encode(gitHubRunsResponse{
			WorkflowRuns: []gitHubRunDTO{
				{ID: 55, RunNumber: 7, Status: "completed", Conclusion: "success", HeadBranch: "main"},
			},
		})
	})

	client := &Client{
		httpClient: &http.Client{Transport: muxRoundTripper{handler: mux}},
	}

	if err := client.SetRuntimeCredential("github", "https://github.acme.com", "ghp_runtime123"); err != nil {
		t.Fatalf("SetRuntimeCredential failed: %v", err)
	}

	cfg := client.GetConfigStatus()
	if !cfg.GitHubConfigured || cfg.GitHubBaseURL != "https://github.acme.com/api/v3" {
		t.Fatalf("unexpected GitHub config after SetRuntimeCredential: %+v", cfg)
	}

	runs, err := client.ListPipelines(context.Background(), "github", "acme/private-app", 5)
	if err != nil {
		t.Fatalf("ListPipelines failed: %v", err)
	}
	if len(runs) != 1 || seenAuth != "Bearer ghp_runtime123" {
		t.Fatalf("expected Bearer auth header and 1 run, got runs=%+v auth=%q", runs, seenAuth)
	}

	if err := client.ClearRuntimeCredential("github"); err != nil {
		t.Fatalf("ClearRuntimeCredential failed: %v", err)
	}
	cfgAfter := client.GetConfigStatus()
	if cfgAfter.GitHubConfigured || cfgAfter.GitHubBaseURL != defaultGitHubURL {
		t.Fatalf("expected cleared runtime credential to revert to default: %+v", cfgAfter)
	}
}

func TestStructuredErrorClassificationAndRetry(t *testing.T) {
	var attempts atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("GET /repos/acme/unauth/actions/runs", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	})
	mux.HandleFunc("GET /repos/acme/forbidden/actions/runs", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	})
	mux.HandleFunc("GET /repos/acme/ratelimited/actions/runs", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-RateLimit-Remaining", "0")
		w.WriteHeader(http.StatusForbidden)
	})
	mux.HandleFunc("GET /repos/acme/private/actions/runs", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	})
	mux.HandleFunc("GET /repos/acme/retry/actions/runs", func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) == 1 {
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_ = json.NewEncoder(w).Encode(gitHubRunsResponse{
			WorkflowRuns: []gitHubRunDTO{{ID: 1, RunNumber: 1, Status: "completed", Conclusion: "success"}},
		})
	})
	mux.HandleFunc("GET /repos/acme/upstream/actions/runs", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	})

	client := &Client{
		httpClient:    &http.Client{Transport: muxRoundTripper{handler: mux}},
		gitHubBaseURL: "https://api.github.local",
	}

	_, err := client.ListPipelines(context.Background(), "github", "acme/unauth", 5)
	if !errors.Is(err, ErrUnauthorized) || !errors.Is(err, ErrAuthRejected) {
		t.Fatalf("expected ErrUnauthorized + ErrAuthRejected, got %v", err)
	}

	_, err = client.ListPipelines(context.Background(), "github", "acme/forbidden", 5)
	if !errors.Is(err, ErrForbidden) || !errors.Is(err, ErrAuthRejected) {
		t.Fatalf("expected ErrForbidden + ErrAuthRejected, got %v", err)
	}

	_, err = client.ListPipelines(context.Background(), "github", "acme/ratelimited", 5)
	if !errors.Is(err, ErrRateLimited) {
		t.Fatalf("expected ErrRateLimited, got %v", err)
	}

	_, err = client.ListPipelines(context.Background(), "github", "acme/private", 5)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.HasToken || !errors.Is(err, ErrResourceNotFound) {
		t.Fatalf("expected unauthenticated APIError wrapping ErrResourceNotFound, got %v", err)
	}

	runs, err := client.ListPipelines(context.Background(), "github", "acme/retry", 5)
	if err != nil || len(runs) != 1 || attempts.Load() != 2 {
		t.Fatalf("expected 429 retry to succeed on 2nd attempt, err=%v attempts=%d", err, attempts.Load())
	}

	_, err = client.ListPipelines(context.Background(), "github", "acme/upstream", 5)
	if !errors.Is(err, ErrUpstream) {
		t.Fatalf("expected ErrUpstream on 502, got %v", err)
	}
}
