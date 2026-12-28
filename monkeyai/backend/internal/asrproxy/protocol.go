package asrproxy

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

const (
	Path       = "/v1/audio/realtime"
	maxControl = 8192
)

var (
	errStart  = errors.New("invalid_start")
	errOption = errors.New("unsupported_option")
	errClient = errors.New("client_error")
)

type start struct {
	Model    string
	Language string
}

func parseStart(data []byte) (start, error) {
	var msg struct {
		Type   string          `json:"type"`
		Model  string          `json:"model"`
		Params json.RawMessage `json:"parameters"`
	}
	if len(data) > maxControl || !utf8.Valid(data) || json.Unmarshal(data, &msg) != nil || msg.Type != "session.start" || strings.TrimSpace(msg.Model) == "" {
		return start{}, errStart
	}
	var params map[string]json.RawMessage
	if msg.Params != nil && (json.Unmarshal(msg.Params, &params) != nil || params == nil) {
		return start{}, errStart
	}
	s := start{Model: msg.Model}
	for k, v := range params {
		if bytes.Equal(v, []byte("null")) {
			return start{}, errStart
		}
		switch k {
		case "language":
			if json.Unmarshal(v, &s.Language) != nil || s.Language == "" {
				return start{}, errStart
			}
		case "speaker_diarization":
			var on bool
			if json.Unmarshal(v, &on) != nil {
				return start{}, errStart
			}
			if on {
				return start{}, errOption
			}
		case "prompt":
			var prompt string
			if json.Unmarshal(v, &prompt) != nil {
				return start{}, errStart
			}
			if prompt != "" {
				return start{}, errOption
			}
		case "hotwords":
			var words []string
			if json.Unmarshal(v, &words) != nil {
				return start{}, errStart
			}
			if len(words) != 0 {
				return start{}, errOption
			}
		default:
			return start{}, errOption
		}
	}
	return s, nil
}

func isCommit(data []byte) bool {
	var msg struct {
		Type string `json:"type"`
	}
	return len(data) <= maxControl && utf8.Valid(data) && json.Unmarshal(data, &msg) == nil && msg.Type == "input.commit"
}

type event struct {
	Type      string  `json:"type"`
	SessionID string  `json:"session_id"`
	Task      string  `json:"task,omitempty"`
	Limit     int     `json:"max_duration_seconds,omitempty"`
	SegmentID string  `json:"segment_id,omitempty"`
	Index     int     `json:"segment_index,omitempty"`
	Text      *string `json:"text,omitempty"`
	Start     *int64  `json:"start_time_ms,omitempty"`
	End       *int64  `json:"end_time_ms,omitempty"`
	Speaker   *int    `json:"speaker_id,omitempty"`
	Final     bool    `json:"final,omitempty"`
	Reason    string  `json:"reason,omitempty"`
	Duration  *int64  `json:"duration_ms,omitempty"`
	Code      string  `json:"code,omitempty"`
	Message   string  `json:"message,omitempty"`
}
