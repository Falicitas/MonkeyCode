package asr

import (
	"encoding/json"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
)

func (a *realtime) parse(data []byte) ([]Result, error) {
	if a.target.Provider == model.ProviderBaizhiyun {
		var ev struct {
			Type  string  `json:"type"`
			Code  string  `json:"code"`
			Text  *string `json:"text"`
			Index int     `json:"segment_index"`
			Start *int64  `json:"start_time_ms"`
			End   *int64  `json:"end_time_ms"`
		}
		if json.Unmarshal(data, &ev) != nil {
			return nil, ErrInvalid
		}
		switch ev.Type {
		case "session.completed":
			return []Result{{Done: true}}, nil
		case "transcript.final", "transcript.delta":
			if ev.Index < 1 || ev.Text == nil {
				return nil, ErrInvalid
			}
			return []Result{{Index: ev.Index, Text: *ev.Text, Final: ev.Type == "transcript.final", Start: ev.Start, End: ev.End}}, nil
		case "error":
			if ev.Code == "provider_auth_error" {
				return nil, ErrAuth
			}
			if ev.Code == "service_busy" {
				return nil, ErrBusy
			}
		}
		return nil, ErrInvalid
	}
	var ev struct {
		Header struct {
			Event string `json:"event"`
			ID    string `json:"task_id"`
		} `json:"header"`
		Payload struct {
			Output struct {
				Sentence struct {
					Text      *string `json:"text"`
					Start     *int64  `json:"begin_time"`
					End       *int64  `json:"end_time"`
					Final     bool    `json:"sentence_end"`
					Heartbeat bool    `json:"heartbeat"`
				} `json:"sentence"`
			} `json:"output"`
			Usage *struct {
				Duration int64 `json:"duration"`
			} `json:"usage"`
		} `json:"payload"`
	}
	if json.Unmarshal(data, &ev) != nil || ev.Header.ID != a.task {
		return nil, ErrInvalid
	}
	if ev.Header.Event == "task-finished" {
		return []Result{{Done: true}}, nil
	}
	if ev.Header.Event != "result-generated" {
		return nil, ErrInvalid
	}
	s := ev.Payload.Output.Sentence
	if s.Heartbeat {
		return nil, nil
	}
	if s.Text == nil {
		return nil, ErrInvalid
	}
	if a.lastStart != nil && s.Start != nil && *s.Start <= *a.lastStart {
		return nil, nil
	}
	e := Result{Index: a.index, Text: *s.Text, Final: s.Final, Start: s.Start, End: s.End}
	if s.Final {
		a.index++
		a.lastStart = s.Start
	}
	if ev.Payload.Usage != nil {
		ms := ev.Payload.Usage.Duration * 1000
		e.Duration = &ms
	}
	return []Result{e}, nil
}
