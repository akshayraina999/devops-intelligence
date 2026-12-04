package cicd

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
	ErrProviderUnsupported = errors.New("unsupported CI/CD provider")
	ErrProjectRequired     = errors.New("CI/CD project or repository is required")
	ErrResourceNotFound    = errors.New("CI/CD resource was not found")
	ErrAuthRejected        = errors.New("CI/CD provider rejected authentication")
)

const (
	defaultGitLabURL = "https://gitlab.com"
	defaultGitHubURL = "https://api.github.com"
	maxLogBytes      = 1024 * 1024
)

type ConfigStatus struct {
	GitLabConfigured     bool   `json:"gitlab_configured"`
	GitLabBaseURL        string `json:"gitlab_base_url"`
	GitLabDefaultProject string `json:"gitlab_default_project,omitempty"`
	GitHubConfigured     bool   `json:"github_configured"`
	GitHubDefaultRepo    string `json:"github_default_repo,omitempty"`
}

type PipelineInfo struct {
	ID              int64   `json:"id"`
	IID             int64   `json:"iid,omitempty"`
	Provider        string  `json:"provider"`
	Project         string  `json:"project"`
	Status          string  `json:"status"`
	Ref             string  `json:"ref"`
	SHA             string  `json:"sha"`
	Source          string  `json:"source,omitempty"`
	WebURL          string  `json:"web_url,omitempty"`
	CreatedAt       string  `json:"created_at,omitempty"`
	UpdatedAt       string  `json:"updated_at,omitempty"`
	DurationSeconds float64 `json:"duration_seconds,omitempty"`
}

type JobInfo struct {
	ID              int64   `json:"id"`
	Name            string  `json:"name"`
	Stage           string  `json:"stage,omitempty"`
	Status          string  `json:"status"`
	FailureReason   string  `json:"failure_reason,omitempty"`
	Ref             string  `json:"ref,omitempty"`
	DurationSeconds float64 `json:"duration_seconds,omitempty"`
	WebURL          string  `json:"web_url,omitempty"`
	StartedAt       string  `json:"started_at,omitempty"`
	FinishedAt      string  `json:"finished_at,omitempty"`
	AllowFailure    bool    `json:"allow_failure,omitempty"`
}

type PipelineDetail struct {
	Pipeline   PipelineInfo `json:"pipeline"`
	Jobs       []JobInfo    `json:"jobs"`
	FailedJobs []JobInfo    `json:"failed_jobs"`
}

type JobLogResult struct {
	Provider  string `json:"provider"`
	Project   string `json:"project"`
	JobID     int64  `json:"job_id"`
	TailLines int    `json:"tail_lines"`
	LineCount int    `json:"line_count"`
	Logs      string `json:"logs"`
}

type RecurringFailurePattern struct {
	JobName           string  `json:"job_name"`
	Stage             string  `json:"stage,omitempty"`
	FailureCount      int     `json:"failure_count"`
	RecentPipelineIDs []int64 `json:"recent_pipeline_ids"`
	SampleReason      string  `json:"sample_reason,omitempty"`
}

type PipelineInsights struct {
	Provider          string                    `json:"provider"`
	Project           string                    `json:"project"`
	TotalPipelines    int                       `json:"total_pipelines"`
	FailedPipelines   int                       `json:"failed_pipelines"`
	SuccessRate       float64                   `json:"success_rate"`
	RecurringFailures []RecurringFailurePattern `json:"recurring_failures"`
	RecentPipelines   []PipelineInfo            `json:"recent_pipelines"`
}

type Client struct {
	httpClient           *http.Client
	gitLabBaseURL        string
	gitLabToken          string
	gitLabDefaultProject string
	gitHubBaseURL        string
	gitHubToken          string
	gitHubDefaultRepo    string
}

func NewClientFromEnv() *Client {
	glURL := strings.TrimRight(strings.TrimSpace(os.Getenv("GITLAB_BASE_URL")), "/")
	if glURL == "" {
		glURL = defaultGitLabURL
	}

	return &Client{
		httpClient: &http.Client{
			Timeout: 15 * time.Second,
		},
		gitLabBaseURL:        glURL,
		gitLabToken:          strings.TrimSpace(os.Getenv("GITLAB_TOKEN")),
		gitLabDefaultProject: strings.TrimSpace(os.Getenv("GITLAB_PROJECT")),
		gitHubBaseURL:        defaultGitHubURL,
		gitHubToken:          strings.TrimSpace(os.Getenv("GITHUB_TOKEN")),
		gitHubDefaultRepo:    strings.TrimSpace(os.Getenv("GITHUB_REPO")),
	}
}

func (c *Client) GetConfigStatus() ConfigStatus {
	return ConfigStatus{
		GitLabConfigured:     c.gitLabToken != "",
		GitLabBaseURL:        c.gitLabBaseURL,
		GitLabDefaultProject: c.gitLabDefaultProject,
		GitHubConfigured:     c.gitHubToken != "",
		GitHubDefaultRepo:    c.gitHubDefaultRepo,
	}
}

func (c *Client) ResolveProviderAndProject(provider, project string) (string, string, error) {
	p := strings.ToLower(strings.TrimSpace(provider))
	if p == "" {
		p = "gitlab"
	}

	proj := normalizeProjectRef(p, project)
	switch p {
	case "gitlab":
		if proj == "" {
			proj = normalizeProjectRef(p, c.gitLabDefaultProject)
		}
		if proj == "" {
			return "", "", ErrProjectRequired
		}
		return p, proj, nil
	case "github":
		if proj == "" {
			proj = normalizeProjectRef(p, c.gitHubDefaultRepo)
		}
		if proj == "" {
			return "", "", ErrProjectRequired
		}
		return p, proj, nil
	default:
		return "", "", fmt.Errorf("%w: %q", ErrProviderUnsupported, provider)
	}
}

func normalizeProjectRef(provider, raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}

	// Support SSH clone strings like git@github.com:owner/repo.git
	if strings.HasPrefix(trimmed, "git@") {
		if idx := strings.Index(trimmed, ":"); idx != -1 {
			trimmed = trimmed[idx+1:]
		}
	}

	if parsed, err := url.Parse(trimmed); err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != "" {
		trimmed = parsed.Path
	} else {
		for _, hostPrefix := range []string{"github.com/", "www.github.com/", "gitlab.com/", "www.gitlab.com/"} {
			if strings.HasPrefix(strings.ToLower(trimmed), hostPrefix) {
				trimmed = trimmed[len(hostPrefix):]
				break
			}
		}
	}

	trimmed = strings.Trim(trimmed, "/")
	trimmed = strings.TrimSuffix(trimmed, ".git")

	if provider == "github" {
		parts := strings.Split(trimmed, "/")
		if len(parts) >= 2 {
			return parts[0] + "/" + parts[1]
		}
		return trimmed
	}

	if provider == "gitlab" {
		if idx := strings.Index(trimmed, "/-/"); idx != -1 {
			trimmed = trimmed[:idx]
		}
	}

	return strings.Trim(trimmed, "/")
}

func (c *Client) ListPipelines(ctx context.Context, provider, project string, limit int) ([]PipelineInfo, error) {
	p, proj, err := c.ResolveProviderAndProject(provider, project)
	if err != nil {
		return nil, err
	}

	if limit <= 0 {
		limit = 20
	} else if limit > 50 {
		limit = 50
	}

	if p == "github" {
		return c.listGitHubRuns(ctx, proj, limit)
	}
	return c.listGitLabPipelines(ctx, proj, limit)
}

func (c *Client) GetPipelineDetail(ctx context.Context, provider, project string, pipelineID int64) (PipelineDetail, error) {
	p, proj, err := c.ResolveProviderAndProject(provider, project)
	if err != nil {
		return PipelineDetail{}, err
	}
	if pipelineID <= 0 {
		return PipelineDetail{}, fmt.Errorf("pipeline id must be positive")
	}

	if p == "github" {
		return c.getGitHubRunDetail(ctx, proj, pipelineID)
	}
	return c.getGitLabPipelineDetail(ctx, proj, pipelineID)
}

func (c *Client) GetJobLogs(ctx context.Context, provider, project string, jobID int64, tailLines int) (JobLogResult, error) {
	p, proj, err := c.ResolveProviderAndProject(provider, project)
	if err != nil {
		return JobLogResult{}, err
	}
	if jobID <= 0 {
		return JobLogResult{}, fmt.Errorf("job id must be positive")
	}
	if tailLines <= 0 {
		tailLines = 150
	} else if tailLines > 1000 {
		tailLines = 1000
	}

	var endpoint string
	if p == "github" {
		endpoint = fmt.Sprintf("%s/repos/%s/actions/jobs/%d/logs", c.gitHubBaseURL, encodeGitHubRepo(proj), jobID)
	} else {
		endpoint = fmt.Sprintf("%s/api/v4/projects/%s/jobs/%d/trace", c.gitLabBaseURL, url.PathEscape(proj), jobID)
	}

	rawBytes, err := c.doGetBytes(ctx, p, endpoint)
	if err != nil {
		return JobLogResult{}, err
	}

	tailed, count := tailTextLines(string(rawBytes), tailLines)
	return JobLogResult{
		Provider:  p,
		Project:   proj,
		JobID:     jobID,
		TailLines: tailLines,
		LineCount: count,
		Logs:      tailed,
	}, nil
}

func (c *Client) AnalyzeInsights(ctx context.Context, provider, project string, limit int) (PipelineInsights, error) {
	p, proj, err := c.ResolveProviderAndProject(provider, project)
	if err != nil {
		return PipelineInsights{}, err
	}

	if limit <= 0 {
		limit = 10
	} else if limit > 25 {
		limit = 25
	}

	pipelines, err := c.ListPipelines(ctx, p, proj, limit)
	if err != nil {
		return PipelineInsights{}, err
	}

	insights := PipelineInsights{
		Provider:          p,
		Project:           proj,
		TotalPipelines:    len(pipelines),
		RecentPipelines:   pipelines,
		RecurringFailures: []RecurringFailurePattern{},
	}

	var failedIDs []int64
	succeededCount := 0
	for _, pl := range pipelines {
		if isFailureStatus(pl.Status) {
			insights.FailedPipelines++
			failedIDs = append(failedIDs, pl.ID)
		} else if pl.Status == "success" || pl.Status == "completed" {
			succeededCount++
		}
	}

	if len(pipelines) > 0 {
		insights.SuccessRate = float64(succeededCount) / float64(len(pipelines)) * 100.0
	}

	if len(failedIDs) == 0 {
		return insights, nil
	}

	// Inspect failed pipelines concurrently (max 4 workers) to find recurring failed jobs.
	if len(failedIDs) > 8 {
		failedIDs = failedIDs[:8]
	}

	type detailRes struct {
		detail PipelineDetail
		err    error
	}
	results := make([]detailRes, len(failedIDs))
	jobsCh := make(chan int, len(failedIDs))
	for i := range failedIDs {
		jobsCh <- i
	}
	close(jobsCh)

	workers := 4
	if len(failedIDs) < workers {
		workers = len(failedIDs)
	}
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobsCh {
				d, derr := c.GetPipelineDetail(ctx, p, proj, failedIDs[idx])
				results[idx] = detailRes{detail: d, err: derr}
			}
		}()
	}
	wg.Wait()

	patterns := make(map[string]*RecurringFailurePattern)
	for _, res := range results {
		if res.err != nil {
			continue
		}
		for _, job := range res.detail.FailedJobs {
			pat, exists := patterns[job.Name]
			if !exists {
				pat = &RecurringFailurePattern{
					JobName: job.Name,
					Stage:   job.Stage,
				}
				patterns[job.Name] = pat
			}
			pat.FailureCount++
			pat.RecentPipelineIDs = append(pat.RecentPipelineIDs, res.detail.Pipeline.ID)
			if pat.SampleReason == "" && job.FailureReason != "" {
				pat.SampleReason = job.FailureReason
			}
		}
	}

	for _, pat := range patterns {
		insights.RecurringFailures = append(insights.RecurringFailures, *pat)
	}
	sort.Slice(insights.RecurringFailures, func(i, j int) bool {
		if insights.RecurringFailures[i].FailureCount != insights.RecurringFailures[j].FailureCount {
			return insights.RecurringFailures[i].FailureCount > insights.RecurringFailures[j].FailureCount
		}
		return insights.RecurringFailures[i].JobName < insights.RecurringFailures[j].JobName
	})

	return insights, nil
}

// --- GitLab implementation ---

type gitLabPipelineDTO struct {
	ID        int64   `json:"id"`
	IID       int64   `json:"iid"`
	Status    string  `json:"status"`
	Ref       string  `json:"ref"`
	SHA       string  `json:"sha"`
	Source    string  `json:"source"`
	WebURL    string  `json:"web_url"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
	Duration  float64 `json:"duration"`
}

type gitLabJobDTO struct {
	ID            int64   `json:"id"`
	Name          string  `json:"name"`
	Stage         string  `json:"stage"`
	Status        string  `json:"status"`
	FailureReason string  `json:"failure_reason"`
	Ref           string  `json:"ref"`
	Duration      float64 `json:"duration"`
	WebURL        string  `json:"web_url"`
	StartedAt     string  `json:"started_at"`
	FinishedAt    string  `json:"finished_at"`
	AllowFailure  bool    `json:"allow_failure"`
}

func (c *Client) listGitLabPipelines(ctx context.Context, project string, limit int) ([]PipelineInfo, error) {
	endpoint := fmt.Sprintf(
		"%s/api/v4/projects/%s/pipelines?per_page=%d",
		c.gitLabBaseURL,
		url.PathEscape(project),
		limit,
	)

	var dtos []gitLabPipelineDTO
	if err := c.doGetJSON(ctx, "gitlab", endpoint, &dtos); err != nil {
		return nil, err
	}

	out := make([]PipelineInfo, 0, len(dtos))
	for _, d := range dtos {
		out = append(out, toGitLabPipelineInfo(project, d))
	}
	return out, nil
}

func (c *Client) getGitLabPipelineDetail(ctx context.Context, project string, pipelineID int64) (PipelineDetail, error) {
	encoded := url.PathEscape(project)
	pipelineURL := fmt.Sprintf("%s/api/v4/projects/%s/pipelines/%d", c.gitLabBaseURL, encoded, pipelineID)
	jobsURL := fmt.Sprintf("%s/api/v4/projects/%s/pipelines/%d/jobs?per_page=100", c.gitLabBaseURL, encoded, pipelineID)

	var (
		plDTO   gitLabPipelineDTO
		jobDTOs []gitLabJobDTO
		plErr   error
		jobsErr error
		wg      sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		plErr = c.doGetJSON(ctx, "gitlab", pipelineURL, &plDTO)
	}()
	go func() {
		defer wg.Done()
		jobsErr = c.doGetJSON(ctx, "gitlab", jobsURL, &jobDTOs)
	}()
	wg.Wait()

	if plErr != nil {
		return PipelineDetail{}, plErr
	}
	if jobsErr != nil {
		return PipelineDetail{}, jobsErr
	}

	jobs := make([]JobInfo, 0, len(jobDTOs))
	failed := make([]JobInfo, 0)
	for _, j := range jobDTOs {
		info := JobInfo{
			ID:              j.ID,
			Name:            j.Name,
			Stage:           j.Stage,
			Status:          j.Status,
			FailureReason:   j.FailureReason,
			Ref:             j.Ref,
			DurationSeconds: j.Duration,
			WebURL:          j.WebURL,
			StartedAt:       j.StartedAt,
			FinishedAt:      j.FinishedAt,
			AllowFailure:    j.AllowFailure,
		}
		jobs = append(jobs, info)
		if isFailureStatus(info.Status) {
			failed = append(failed, info)
		}
	}

	return PipelineDetail{
		Pipeline:   toGitLabPipelineInfo(project, plDTO),
		Jobs:       jobs,
		FailedJobs: failed,
	}, nil
}

func toGitLabPipelineInfo(project string, d gitLabPipelineDTO) PipelineInfo {
	return PipelineInfo{
		ID:              d.ID,
		IID:             d.IID,
		Provider:        "gitlab",
		Project:         project,
		Status:          d.Status,
		Ref:             d.Ref,
		SHA:             d.SHA,
		Source:          d.Source,
		WebURL:          d.WebURL,
		CreatedAt:       d.CreatedAt,
		UpdatedAt:       d.UpdatedAt,
		DurationSeconds: d.Duration,
	}
}

// --- GitHub Actions implementation ---

type gitHubRunsResponse struct {
	WorkflowRuns []gitHubRunDTO `json:"workflow_runs"`
}

type gitHubRunDTO struct {
	ID         int64  `json:"id"`
	RunNumber  int64  `json:"run_number"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	HeadBranch string `json:"head_branch"`
	HeadSHA    string `json:"head_sha"`
	Event      string `json:"event"`
	HTMLURL    string `json:"html_url"`
	CreatedAt  string `json:"created_at"`
	UpdatedAt  string `json:"updated_at"`
}

type gitHubJobsResponse struct {
	Jobs []gitHubJobDTO `json:"jobs"`
}

type gitHubJobDTO struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Status      string `json:"status"`
	Conclusion  string `json:"conclusion"`
	HeadBranch  string `json:"head_branch"`
	HTMLURL     string `json:"html_url"`
	StartedAt   string `json:"started_at"`
	CompletedAt string `json:"completed_at"`
}

func (c *Client) listGitHubRuns(ctx context.Context, repo string, limit int) ([]PipelineInfo, error) {
	endpoint := fmt.Sprintf("%s/repos/%s/actions/runs?per_page=%d", c.gitHubBaseURL, encodeGitHubRepo(repo), limit)
	var dto gitHubRunsResponse
	if err := c.doGetJSON(ctx, "github", endpoint, &dto); err != nil {
		return nil, err
	}

	out := make([]PipelineInfo, 0, len(dto.WorkflowRuns))
	for _, r := range dto.WorkflowRuns {
		out = append(out, toGitHubPipelineInfo(repo, r))
	}
	return out, nil
}

func (c *Client) getGitHubRunDetail(ctx context.Context, repo string, runID int64) (PipelineDetail, error) {
	encodedRepo := encodeGitHubRepo(repo)
	runURL := fmt.Sprintf("%s/repos/%s/actions/runs/%d", c.gitHubBaseURL, encodedRepo, runID)
	jobsURL := fmt.Sprintf("%s/repos/%s/actions/runs/%d/jobs?per_page=100", c.gitHubBaseURL, encodedRepo, runID)

	var (
		runDTO  gitHubRunDTO
		jobsDTO gitHubJobsResponse
		runErr  error
		jobsErr error
		wg      sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		runErr = c.doGetJSON(ctx, "github", runURL, &runDTO)
	}()
	go func() {
		defer wg.Done()
		jobsErr = c.doGetJSON(ctx, "github", jobsURL, &jobsDTO)
	}()
	wg.Wait()

	if runErr != nil {
		return PipelineDetail{}, runErr
	}
	if jobsErr != nil {
		return PipelineDetail{}, jobsErr
	}

	jobs := make([]JobInfo, 0, len(jobsDTO.Jobs))
	failed := make([]JobInfo, 0)
	for _, j := range jobsDTO.Jobs {
		status := j.Status
		if j.Conclusion != "" {
			status = j.Conclusion
		}
		info := JobInfo{
			ID:         j.ID,
			Name:       j.Name,
			Status:     status,
			Ref:        j.HeadBranch,
			WebURL:     j.HTMLURL,
			StartedAt:  j.StartedAt,
			FinishedAt: j.CompletedAt,
		}
		if isFailureStatus(status) {
			info.FailureReason = status
			failed = append(failed, info)
		}
		jobs = append(jobs, info)
	}

	return PipelineDetail{
		Pipeline:   toGitHubPipelineInfo(repo, runDTO),
		Jobs:       jobs,
		FailedJobs: failed,
	}, nil
}

func toGitHubPipelineInfo(repo string, r gitHubRunDTO) PipelineInfo {
	status := r.Status
	if r.Conclusion != "" {
		status = r.Conclusion
	}
	return PipelineInfo{
		ID:        r.ID,
		IID:       r.RunNumber,
		Provider:  "github",
		Project:   repo,
		Status:    status,
		Ref:       r.HeadBranch,
		SHA:       r.HeadSHA,
		Source:    r.Event,
		WebURL:    r.HTMLURL,
		CreatedAt: r.CreatedAt,
		UpdatedAt: r.UpdatedAt,
	}
}

func encodeGitHubRepo(repo string) string {
	parts := strings.Split(strings.Trim(repo, "/"), "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}

// --- Shared HTTP & text helpers ---

func (c *Client) doGetJSON(ctx context.Context, provider, endpoint string, target any) error {
	raw, err := c.doGetBytes(ctx, provider, endpoint)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, target); err != nil {
		return fmt.Errorf("decode %s response: %w", provider, err)
	}
	return nil
}

func (c *Client) doGetBytes(ctx context.Context, provider, endpoint string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}

	if provider == "gitlab" {
		req.Header.Set("Accept", "application/json")
		if c.gitLabToken != "" {
			req.Header.Set("PRIVATE-TOKEN", c.gitLabToken)
		}
	} else {
		req.Header.Set("Accept", "application/vnd.github+json")
		req.Header.Set("User-Agent", "devops-intelligence/1.0")
		if c.gitHubToken != "" {
			req.Header.Set("Authorization", "Bearer "+c.gitHubToken)
		}
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxLogBytes))
	if err != nil {
		return nil, err
	}

	switch resp.StatusCode {
	case http.StatusOK:
		return body, nil
	case http.StatusNotFound:
		return nil, ErrResourceNotFound
	case http.StatusUnauthorized, http.StatusForbidden:
		return nil, ErrAuthRejected
	default:
		return nil, fmt.Errorf("%s API returned HTTP %d", provider, resp.StatusCode)
	}
}

func isFailureStatus(status string) bool {
	switch strings.ToLower(status) {
	case "failed", "failure", "timed_out", "action_required":
		return true
	default:
		return false
	}
}

func tailTextLines(raw string, maxLines int) (string, int) {
	cleaned := strings.TrimRight(raw, "\r\n")
	if cleaned == "" {
		return "", 0
	}
	lines := strings.Split(cleaned, "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	return strings.Join(lines, "\n"), len(lines)
}

func ParsePositiveInt64(raw string) (int64, error) {
	v, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || v <= 0 {
		return 0, fmt.Errorf("identifier must be a positive integer")
	}
	return v, nil
}
