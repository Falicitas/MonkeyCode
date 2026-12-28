package asr

import (
	"encoding/binary"
	"testing"
)

func TestVolc(t *testing.T) {
	v := volcState{}
	for i, tc := range []struct {
		raw  string
		want string
		last bool
	}{
		{`{"result":{"text":"好"}}`, "好", false},
		{`{"result":{"text":"好，好","utterances":[{"text":"好，","definite":true}]}}`, "好，", false},
		{`{"result":{"text":"好，好。","utterances":[{"text":"好，","definite":true},{"text":"好。","definite":true}]}}`, "好。", true},
	} {
		frame, err := volcPacket(1, 0, []byte(tc.raw))
		if err != nil {
			t.Fatal(err)
		}
		frame[1] = 0x90
		if tc.last {
			frame[1] = 0x93
			frame = append(frame[:4:4], append([]byte{255, 255, 255, 255}, frame[4:]...)...)
		}
		out, err := v.parse(frame)
		if err != nil || len(out) == 0 || out[0].Text != tc.want || out[len(out)-1].Done != tc.last {
			t.Fatal(i, out, err)
		}
	}
	data := make([]byte, 12)
	data[0] = 0x11
	data[1] = 0xf0
	binary.BigEndian.PutUint32(data[4:], 400)
	for _, frame := range [][]byte{nil, {0x11, 0x93}, data, {0x11, 0x93, 0x11, 0, 0, 0, 0, 0}} {
		if _, _, err := volcPayload(frame); err == nil {
			t.Fatal("未拒绝错误帧")
		}
	}
}
