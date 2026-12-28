package asrproxy

import (
	"bytes"
	"encoding/binary"
	"testing"
	"time"
)

func TestDurationLimitAndCommit(t *testing.T) {
	r := newRecording(1, true)
	if _, err := r.commit(); err != errClient {
		t.Fatal(err)
	}
	if _, err := r.accept(make([]byte, 30400), 0); err != nil {
		t.Fatal(err)
	}
	tail := bytes.Repeat([]byte{4}, 6400)
	p, err := r.accept(tail, time.Second)
	if err != nil || len(p) != 1600 || r.duration() != 1000 || r.reason != "duration_limit" {
		t.Fatal(len(p), err, r)
	}
	if send, err := r.commit(); send || err != nil {
		t.Fatal(send, err)
	}
	if p, err := r.accept(tail, time.Second); p != nil || err != nil {
		t.Fatal(err)
	}
	w := r.wave()
	le := binary.LittleEndian
	if len(w) != 32044 || le.Uint32(w[40:]) != 32000 || le.Uint32(w[24:]) != 16000 || le.Uint32(w[4:]) != 32036 || !bytes.Equal(w[30444:], tail[:1600]) {
		t.Fatal("WAV 头或尾帧错误")
	}
}
func TestFrameGuard(t *testing.T) {
	r := newRecording(60, false)
	for _, p := range [][]byte{{1}, make([]byte, 32002), []byte("RIFF1234WAVE"), []byte("OggS")} {
		if _, err := r.accept(p, 0); err != errAudio {
			t.Fatal(err)
		}
	}
	for _, n := range []int{0, 2, 30, 31968} {
		if _, err := r.accept(make([]byte, n), 0); err != nil {
			t.Fatal(err)
		}
	}
	if r.wav != nil || r.duration() != 1000 {
		t.Fatal("录音计量错误")
	}
	if _, err := r.accept([]byte{1, 2}, 0); err != errClient {
		t.Fatal(err)
	}
	if send, err := r.commit(); !send || err != nil {
		t.Fatal(send, err)
	}
	if _, err := r.commit(); err != errClient {
		t.Fatal(err)
	}
	if _, err := r.accept([]byte{1, 2}, time.Second); err != errClient {
		t.Fatal(err)
	}
}
