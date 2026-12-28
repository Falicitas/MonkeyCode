package asrproxy

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestOriginalStart(t *testing.T) {
	s, err := parseStart([]byte(`{"type":"session.start","model":"paraformer-realtime-v2@10111111-1111-4111-8111-111111111111","parameters":{"language":"zh-CN","speaker_diarization":false}}`))
	if err != nil || s.Language != "zh-CN" || s.Model != "paraformer-realtime-v2@10111111-1111-4111-8111-111111111111" {
		t.Fatal(s, err)
	}
	for _, tc := range []struct {
		body string
		want error
	}{
		{`{"type":"session.start","model":"deepseek-asr"}`, nil},
		{`{"type":"session.start","model":"m","parameters":{"hotwords":[],"prompt":""}}`, nil},
		{`{"type":"session.start"}`, errStart},
		{`{"type":"session.start","model":"  "}`, errStart},
		{`{"type":"session.start","model":"m","parameters":null}`, errStart},
		{`{"type":"session.start","model":"m","parameters":{"language":false}}`, errStart},
		{`{"type":"session.start","model":"m","parameters":{"speaker_diarization":true}}`, errOption},
		{`{"type":"session.start","model":"m","parameters":{"hotwords":["x"]}}`, errOption},
		{`{"type":"session.start","model":"m","parameters":{"prompt":"x"}}`, errOption},
		{`{"type":"session.start","model":"m","parameters":{"other":false}}`, errOption},
		{`{"type":"input.commit"}`, errStart},
	} {
		if _, err := parseStart([]byte(tc.body)); err != tc.want {
			t.Errorf("%s: %v", tc.body, err)
		}
	}
	if !isCommit([]byte(`{"type":"input.commit"}`)) || isCommit([]byte(`{"type":"input.cancel"}`)) {
		t.Fatal("提交指令不兼容")
	}
}

func TestOriginalEvents(t *testing.T) {
	for _, raw := range []string{
		`{"type":"session.created","session_id":"s","task":"speech-to-text","max_duration_seconds":30}`,
		`{"type":"transcript.delta","session_id":"s","segment_id":"a","segment_index":1,"text":"明天"}`,
		`{"type":"transcript.final","session_id":"s","segment_id":"a","segment_index":1,"text":"明天。","start_time_ms":0,"end_time_ms":500,"speaker_id":0,"final":true}`,
		`{"type":"session.completed","session_id":"s","reason":"duration_limit","text":"","duration_ms":0}`,
		`{"type":"error","session_id":"s","code":"invalid_start","message":"请选择模型"}`,
	} {
		var e event
		var want, got map[string]any
		if err := json.Unmarshal([]byte(raw), &e); err != nil {
			t.Fatal(err)
		}
		out, err := json.Marshal(e)
		if err != nil {
			t.Fatal(err)
		}
		if json.Unmarshal([]byte(raw), &want) != nil || json.Unmarshal(out, &got) != nil || !reflect.DeepEqual(want, got) {
			t.Fatalf("%s => %s", raw, out)
		}
	}
}
