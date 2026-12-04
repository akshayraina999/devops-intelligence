package cicd

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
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
