package asrproxy

import (
	"bytes"
	"encoding/binary"
	"errors"
	"time"
)

const (
	bytesPerSecond = 32000
	wavHeader      = 44
)

var errAudio = errors.New("unsupported_audio")

type recording struct {
	limit    int
	accepted int
	reason   string
	wav      []byte
}

func newRecording(seconds int, batch bool) *recording {
	r := &recording{limit: seconds * bytesPerSecond}
	if batch {
		r.wav = make([]byte, wavHeader, wavHeader+r.limit)
	}
	return r
}

func (r *recording) duration() int64 { return int64(r.accepted / 32) }

// accept 和 commit 由同一事件循环调用。到限后可能还有已在途的帧。
func (r *recording) accept(p []byte, elapsed time.Duration) ([]byte, error) {
	if r.reason == "duration_limit" {
		return nil, nil
	}
	if r.reason != "" {
		return nil, errClient
	}
	if len(p) == 0 {
		return nil, nil
	}
	if len(p)%2 != 0 || len(p) > bytesPerSecond {
		return nil, errAudio
	}
	if r.accepted == 0 && (bytes.HasPrefix(p, []byte("OggS")) || bytes.HasPrefix(p, []byte("fLaC")) || (len(p) >= 12 && string(p[:4]) == "RIFF" && string(p[8:12]) == "WAVE")) {
		return nil, errAudio
	}
	p = p[:min(len(p), r.limit-r.accepted)]
	if time.Duration(r.accepted+len(p))*(time.Second/bytesPerSecond) > elapsed+time.Second {
		return nil, errClient
	}
	r.accepted += len(p)
	if r.wav != nil {
		r.wav = append(r.wav, p...)
	}
	if r.accepted == r.limit {
		r.reason = "duration_limit"
	}
	return p, nil
}

func (r *recording) commit() (bool, error) {
	if r.reason == "duration_limit" {
		return false, nil
	}
	if r.accepted == 0 || r.reason != "" {
		return false, errClient
	}
	r.reason = "user_commit"
	return true, nil
}

func (r *recording) wave() []byte {
	h := r.wav[:wavHeader]
	copy(h, "RIFF")
	copy(h[8:], "WAVEfmt ")
	copy(h[36:], "data")
	le := binary.LittleEndian
	le.PutUint32(h[4:], uint32(36+r.accepted))
	le.PutUint32(h[16:], 16)
	le.PutUint16(h[20:], 1)
	le.PutUint16(h[22:], 1)
	le.PutUint32(h[24:], 16000)
	le.PutUint32(h[28:], bytesPerSecond)
	le.PutUint16(h[32:], 2)
	le.PutUint16(h[34:], 16)
	le.PutUint32(h[40:], uint32(r.accepted))
	return r.wav
}
