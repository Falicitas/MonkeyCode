package asrproxy

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/asr"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/coder/websocket"
)

// 16 kHz 单声道 PCM S16LE。仅管理员主动测试时发给所选服务。
//
//go:embed sample.pcm
var sample []byte

const sampleText = "生活就像海洋，只有意志坚强的人才能到达彼岸。"

func NewProbe(models *model.Service, open func(context.Context, model.ASRTarget) (asr.Adapter, error)) http.HandlerFunc {
	slots := make(chan struct{}, 4)
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(r.Context(), 150*time.Second)
		defer cancel()
		fail := func(status int, message string) {
			web.JSON(ctx, w, status, map[string]any{"error": web.Body(ctx, "model_error", message)})
		}
		var in model.ASRProbeInput
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF {
			fail(http.StatusBadRequest, "语音测试配置格式无效")
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			fail(http.StatusTooManyRequests, "语音测试繁忙，请稍后重试")
			return
		}
		target, err := models.ASRProbeTarget(ctx, in)
		if err != nil {
			fail(http.StatusBadRequest, err.Error())
			return
		}
		prep, stop := context.WithTimeout(ctx, 15*time.Second)
		adapter, err := open(prep, target)
		stop()
		var text string
		if err == nil {
			defer adapter.Close()
			text, err = probeSample(ctx, adapter, target.Protocol == model.ProtocolBatch, target.ASRConfig.Timeout)
		}
		if err != nil {
			if r.Context().Err() != nil {
				return
			}
			message := messages[errorCode(err)]
			if upstream, ok := errors.AsType[*asr.StatusError](err); ok {
				switch upstream.Status {
				case http.StatusNotFound:
					message = "语音上游返回 HTTP 404，请检查 Base URL 是否为完整的识别接口地址"
				case http.StatusUnauthorized, http.StatusForbidden:
					message = fmt.Sprintf("语音上游返回 HTTP %d，请检查凭据和服务权限", upstream.Status)
				default:
					message = fmt.Sprintf("语音上游返回 HTTP %d", upstream.Status)
				}
			}
			status := http.StatusBadGateway
			if errors.Is(err, context.DeadlineExceeded) {
				status = http.StatusGatewayTimeout
			}
			fail(status, message)
			return
		}
		for _, secret := range []string{target.APIKey, target.AppKey, target.AccessKey} {
			if secret != "" && strings.Contains(text, secret) {
				fail(http.StatusBadGateway, "语音服务返回异常内容")
				return
			}
		}
		actual := normalizeTranscript(text)
		if actual == "" {
			fail(http.StatusBadGateway, "语音服务未返回有效识别文本，请检查默认语言")
			return
		}
		web.JSON(ctx, w, http.StatusOK, map[string]any{
			"expected": sampleText, "text": text, "matched": actual == normalizeTranscript(sampleText),
		})
	}
}

func normalizeTranscript(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsPunct(r) {
			return -1
		}
		return r
	}, text)
}

func probeSample(ctx context.Context, a asr.Adapter, batch bool, timeout int) (string, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	in := make(chan frame, 1)
	r := newRecording((len(sample)+bytesPerSecond-1)/bytesPerSecond, batch)
	// 批量服务直接提交整段 WAV，不必等待模拟录音结束。
	if batch {
		r.wav = append(r.wav, sample...)
		r.accepted = len(sample)
		in <- frame{kind: websocket.MessageText, data: []byte(`{"type":"input.commit"}`)}
	} else {
		go streamSample(ctx, in)
	}
	r.limit = len(sample)
	text, _, _, err := record(ctx, in, a, r, timeout, nil, nil)
	return strings.TrimSpace(text), err
}

func streamSample(ctx context.Context, in chan<- frame) {
	const chunk = bytesPerSecond / 5
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	for offset := 0; offset < len(sample); offset += chunk {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		data := sample[offset:min(offset+chunk, len(sample))]
		select {
		case <-ctx.Done():
			return
		case in <- frame{kind: websocket.MessageBinary, data: data}:
		}
	}
}
