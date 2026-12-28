package asrproxy

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/asr"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/coder/websocket"
)

func (s *session) run(ctx context.Context, in <-chan frame, user, chat string) (result error) {
	var first frame
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(10 * time.Second):
		return errStart
	case first = <-in:
	}
	if first.kind != websocket.MessageText {
		return errStart
	}
	m, err := parseStart(first.data)
	if err != nil {
		return err
	}
	prep, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	p := s.proxy
	target, err := p.models.ResolveASR(prep, user, m.Model)
	if err != nil {
		return err
	}
	cfg := target.ASRConfig
	if m.Language == "" {
		m.Language = cfg.Language
	}
	if !target.SupportsASRLanguage(m.Language) {
		return errOption
	}
	batch := target.Protocol == model.ProtocolBatch
	if batch {
		memory := int64(cfg.MaxSeconds*bytesPerSecond + wavHeader)
		defer p.memory.Add(-memory)
		if p.memory.Add(memory) > 128<<20 {
			return asr.ErrBusy
		}
	}
	res, err := p.charges.Begin(prep, billing.Request{Category: "asr", UserID: user, ResourceID: target.ID, SessionID: chat, IdempotencyKey: s.id, RequestHash: resource.Hash(map[string]string{"model": target.ID, "user": user, "language": m.Language})})
	if err != nil {
		if errors.Is(err, billing.ErrASRBusy) {
			return err
		}
		if e, ok := errors.AsType[*resource.Error](err); ok && e.Status == 402 {
			return errors.New("insufficient_balance")
		}
		return errors.New("wallet_unavailable")
	}
	var written, nonempty bool
	defer func() {
		status, code := "written", ""
		if !written {
			status = "failed"
			if ctx.Err() != nil {
				status = "cancelled"
			}
			if result != nil {
				code = errorCode(result)
			}
		}
		c, stop := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
		defer stop()
		if err := p.charges.EndASR(c, res.ID, status, code, nonempty); err != nil {
			slog.With("error", err, "transaction_id", res.ID).ErrorContext(c, "语音交易待恢复")
		}
	}()
	a, err := p.open(prep, target, m.Language)
	if err != nil {
		return err
	}
	defer a.Close()
	cancel()
	if res.AudioSeconds < 1 || res.AudioSeconds > cfg.MaxSeconds {
		return errors.New("internal_error")
	}
	r := newRecording(res.AudioSeconds, batch)
	if err = s.send(ctx, event{Type: "session.created", Task: "speech-to-text", Limit: res.AudioSeconds}); err != nil {
		return err
	}
	s.ready.Store(true)
	text, task, ms, err := record(ctx, in, a, r, cfg.Timeout, func() error {
		return s.proxy.charges.Start(ctx, res.ID)
	}, s.send)
	if err != nil {
		return err
	}
	nonempty = strings.TrimSpace(text) != ""
	if !nonempty {
		text = ""
	}
	if err = p.charges.PrepareASR(ctx, res.ID, int64(r.accepted), r.reason, task, ms); err != nil {
		return err
	}
	duration := r.duration()
	err = s.send(ctx, event{Type: "session.completed", Reason: r.reason, Text: &text, Duration: &duration})
	written = err == nil
	return err
}

func record(ctx context.Context, in <-chan frame, a asr.Adapter, r *recording, timeout int, start func() error, emit func(context.Context, event) error) (string, string, *int64, error) {
	started := time.Now()
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	wall := time.NewTimer(time.Duration(r.limit/bytesPerSecond+15) * time.Second)
	defer wall.Stop()
	var text strings.Builder
	var ms *int64
	var task string
	next := 1
	partial := false
	for {
		select {
		case <-ctx.Done():
			return "", "", nil, ctx.Err()
		case <-timer.C:
			if r.reason != "" {
				if r.wav == nil {
					logging.FromContext(ctx).WarnContext(ctx, "等待实时语音识别结果超时", "event", "upstream.failed", "module", "asr", "stage", "wait", "error", context.DeadlineExceeded)
				}
				return "", "", nil, context.DeadlineExceeded
			}
			return "", "", nil, errors.New("audio_idle_timeout")
		case <-wall.C:
			return "", "", nil, errors.New("audio_idle_timeout")
		case f := <-in:
			if f.early {
				return "", "", nil, errClient
			}
			if f.kind == websocket.MessageText {
				if !isCommit(f.data) {
					return "", "", nil, errClient
				}
				send, err := r.commit()
				if err != nil {
					return "", "", nil, err
				}
				if !send {
					continue
				}
			} else {
				data, err := r.accept(f.data, time.Since(started))
				if err != nil {
					return "", "", nil, err
				}
				if len(data) == 0 {
					continue
				}
				timer.Reset(5 * time.Second)
				if r.accepted == len(data) && start != nil {
					if err = start(); err != nil {
						return "", "", nil, err
					}
				}
				if r.wav == nil {
					c, cancel := context.WithTimeout(ctx, 5*time.Second)
					err = a.Audio(c, data)
					cancel()
					if err != nil {
						return "", "", nil, err
					}
				}
				if r.reason == "" {
					continue
				}
			}
			wall.Stop()
			wait := time.Duration(timeout) * time.Second
			// 手动和到限提交共享同一转换，每个连接只进入一次。
			operation, stop := context.WithTimeout(ctx, wait)
			defer stop()
			timer.Reset(wait)
			var wav []byte
			if r.wav != nil {
				wav = r.wave()
			}
			if err := a.Submit(operation, wav); err != nil {
				return "", "", nil, err
			}
		case ev, ok := <-a.Results():
			if !ok {
				return "", "", nil, asr.ErrInterrupted
			}
			if ev.Err != nil {
				return "", "", nil, ev.Err
			}
			if ev.TaskID != "" {
				task = ev.TaskID
			}
			if ev.Duration != nil {
				ms = ev.Duration
			}
			if ev.Index >= next {
				if ev.Index != next || (r.wav != nil && (!ev.Final || next != 1 || r.reason == "")) {
					return "", "", nil, asr.ErrInvalid
				}
				if len(ev.Text) > 1<<20 || text.Len()+len(ev.Text) > 1<<20 {
					return "", "", nil, asr.ErrInvalid
				}
				e := event{Type: "transcript.delta", SegmentID: "segment-" + strconv.Itoa(next), Index: next, Text: &ev.Text}
				partial = !ev.Final && ev.Text != ""
				if ev.Final {
					e.Type = "transcript.final"
					e.Final = true
					e.Start = ev.Start
					e.End = ev.End
					text.WriteString(ev.Text)
					next++
				}
				if emit != nil {
					if err := emit(ctx, e); err != nil {
						return "", "", nil, err
					}
				}
			}
			if ev.Done {
				if partial || r.reason == "" || (r.wav != nil && next != 2) {
					return "", "", nil, asr.ErrInterrupted
				}
				return text.String(), task, ms, nil
			}
		}
	}
}
