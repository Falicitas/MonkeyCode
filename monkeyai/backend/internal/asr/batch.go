package asr

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/netpolicy"
)

type batch struct {
	client  *http.Client
	target  model.ASRTarget
	results chan Result
}

func (b *batch) Audio(context.Context, []byte) error { return ErrInvalid }
func (b *batch) Results() <-chan Result              { return b.results }
func (b *batch) Close()                              {}
func (b *batch) Submit(ctx context.Context, wav []byte) error {
	if len(wav) <= 44 || len(wav) > 3840044 {
		return ErrInvalid
	}
	ctx = netpolicy.WithModelOwner(ctx, "system")
	go func() {
		r := b.deepseek(ctx, wav)
		r.Final = true
		r.Index = 1
		r.Done = true
		select {
		case b.results <- r:
		case <-ctx.Done():
		}
	}()
	return nil
}

type StatusError struct {
	Status int
}

func (e *StatusError) Error() string { return e.Unwrap().Error() }

func (e *StatusError) Unwrap() error {
	switch e.Status {
	case 401, 403:
		return ErrAuth
	case 429, 503:
		return ErrBusy
	case 408, 504:
		return context.DeadlineExceeded
	default:
		return ErrInvalid
	}
}

type batchReply struct {
	status int
	body   []byte
}

func (b *batch) invalid(ctx context.Context, reply batchReply, reason string) error {
	attrs := businessAttrs(reply.body, secrets(b.target)...)
	failureLogger(ctx, b.target, "submit").With("upstream_status", reply.status, "error", ErrInvalid).
		LogAttrs(ctx, slog.LevelWarn, reason, attrs...)
	return ErrInvalid
}

func (b *batch) request(ctx context.Context, contentType string, body io.Reader, dst any) (batchReply, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, b.target.BaseURL, body)
	if err != nil {
		logHTTPFailure(ctx, b.target, "submit", http.MethodPost, nil, err)
		return batchReply{}, ErrInvalid
	}
	req.Header.Set("Authorization", "Bearer "+b.target.APIKey)
	req.Header.Set("Content-Type", contentType)
	resp, err := b.client.Do(req)
	if err != nil {
		logHTTPFailure(ctx, b.target, "submit", http.MethodPost, nil, err)
		if errors.Is(err, context.DeadlineExceeded) {
			return batchReply{}, context.DeadlineExceeded
		}
		return batchReply{}, ErrConnection
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		logHTTPFailure(ctx, b.target, "submit", http.MethodPost, resp, nil)
		return batchReply{}, &StatusError{Status: resp.StatusCode}
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (4<<20)+1))
	if err == nil {
		if len(raw) > 4<<20 {
			err = errors.New("语音上游响应超过 4 MiB")
		} else {
			err = json.Unmarshal(raw, dst)
		}
	}
	if err != nil {
		logHTTPFailure(ctx, b.target, "submit", http.MethodPost, resp, err)
		return batchReply{}, ErrInvalid
	}
	return batchReply{resp.StatusCode, raw}, nil
}
func (b *batch) deepseek(ctx context.Context, wav []byte) Result {
	// 分段拼装 multipart，避免再拷贝整段 WAV。
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	if _, err := w.CreateFormFile("file", "audio.wav"); err != nil {
		return Result{Err: err}
	}
	head := buf.Len()
	if err := w.Close(); err != nil {
		return Result{Err: err}
	}
	body := io.MultiReader(bytes.NewReader(buf.Bytes()[:head]), bytes.NewReader(wav), bytes.NewReader(buf.Bytes()[head:]))
	var resp struct {
		Text     *string `json:"text"`
		ID       string  `json:"request_id"`
		Duration *int64  `json:"duration_ms"`
	}
	reply, err := b.request(ctx, w.FormDataContentType(), body, &resp)
	if err != nil {
		return Result{Err: err}
	}
	if resp.Text == nil {
		return Result{Err: b.invalid(ctx, reply, "语音上游未返回识别文本")}
	}
	return Result{Text: *resp.Text, TaskID: resp.ID, Duration: resp.Duration}
}
