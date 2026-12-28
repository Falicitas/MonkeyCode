package asr

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"io"
	"strings"
)

func volcPacket(kind, flags byte, payload []byte) ([]byte, error) {
	encoding := byte(1)
	if kind == 1 {
		encoding = 0x11
	}
	var buf bytes.Buffer
	buf.Write([]byte{0x11, kind<<4 | flags, encoding, 0, 0, 0, 0, 0})
	z := gzip.NewWriter(&buf)
	if _, err := z.Write(payload); err != nil {
		return nil, err
	}
	if err := z.Close(); err != nil {
		return nil, err
	}
	binary.BigEndian.PutUint32(buf.Bytes()[4:], uint32(buf.Len()-8))
	return buf.Bytes(), nil
}

type volcError struct {
	code        uint32
	compression byte
	body        []byte
}

func (e *volcError) Error() string { return e.Unwrap().Error() }

func (e *volcError) Unwrap() error {
	if e.code == 429 {
		return ErrBusy
	}
	return ErrInvalid
}

func volcPayload(data []byte) ([]byte, bool, error) {
	if len(data) < 8 || data[0]>>4 != 1 || data[0]&15 == 0 {
		return nil, false, ErrInvalid
	}
	kind, flags := data[1]>>4, data[1]&15
	offset := 4 * int(data[0]&15)
	if kind == 15 {
		if len(data) < offset+8 || int(binary.BigEndian.Uint32(data[offset+4:])) != len(data)-offset-8 {
			return nil, false, ErrInvalid
		}
		code := binary.BigEndian.Uint32(data[offset:])
		return nil, false, &volcError{code, data[2] & 15, data[offset+8:]}
	}
	if kind != 9 || flags > 3 || data[2]>>4 != 1 {
		return nil, false, ErrInvalid
	}
	if flags&1 == 1 {
		offset += 4
	}
	if len(data) < offset+4 || int(binary.BigEndian.Uint32(data[offset:])) != len(data)-offset-4 {
		return nil, false, ErrInvalid
	}
	body, err := volcBody(data[2]&15, data[offset+4:])
	return body, flags&2 != 0, err
}

func volcBody(compression byte, body []byte) ([]byte, error) {
	switch compression {
	case 0:
	case 1:
		r, err := gzip.NewReader(bytes.NewReader(body))
		if err != nil {
			return nil, ErrInvalid
		}
		defer r.Close()
		body, err = io.ReadAll(io.LimitReader(r, (4<<20)+1))
		if err != nil || len(body) > 4<<20 {
			return nil, ErrInvalid
		}
	default:
		return nil, ErrInvalid
	}
	return body, nil
}

type volcState struct {
	confirmed string
	index     int
}

func (v *volcState) parse(frame []byte) ([]Result, error) {
	raw, last, err := volcPayload(frame)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Info struct {
			Duration *int64 `json:"duration"`
		} `json:"audio_info"`
		Result struct {
			Text      *string `json:"text"`
			Sentences []struct {
				Text     string `json:"text"`
				Definite bool   `json:"definite"`
				Start    *int64 `json:"start_time"`
				End      *int64 `json:"end_time"`
			} `json:"utterances"`
		} `json:"result"`
	}
	if json.Unmarshal(raw, &payload) != nil {
		return nil, ErrInvalid
	}
	if payload.Result.Text == nil {
		if last {
			return nil, ErrInvalid
		}
		return nil, nil
	}
	full := *payload.Result.Text
	if !strings.HasPrefix(full, v.confirmed) {
		return nil, ErrInvalid
	}
	var out []Result
	// 仅按已确认前缀和分句位置推进，同样的词可以连续出现。
	for v.index < len(payload.Result.Sentences) {
		u := payload.Result.Sentences[v.index]
		if !u.Definite || u.Text == "" || !strings.HasPrefix(full[len(v.confirmed):], u.Text) {
			break
		}
		v.index++
		v.confirmed = full[:len(v.confirmed)+len(u.Text)]
		out = append(out, Result{Index: v.index, Final: true, Text: u.Text, Start: u.Start, End: u.End})
	}
	if tail := full[len(v.confirmed):]; tail != "" {
		out = append(out, Result{Index: v.index + 1, Text: tail, Final: last})
	}
	if last {
		out = append(out, Result{Done: true, Duration: payload.Info.Duration})
	}
	return out, nil
}
