package asr

import (
	"context"
	"errors"
)

var (
	ErrAuth        = errors.New("provider_auth_error")
	ErrBusy        = errors.New("service_busy")
	ErrConnection  = errors.New("provider_connection_error")
	ErrInvalid     = errors.New("provider_error")
	ErrInterrupted = errors.New("realtime_interrupted")
)

type Result struct {
	Index      int
	Text       string
	Final      bool
	Start, End *int64
	Done       bool
	TaskID     string
	Duration   *int64
	Err        error
}

// 流式适配器逐段输出完整快照；批量适配器在提交时接收 WAV。
type Adapter interface {
	Audio(context.Context, []byte) error
	Submit(context.Context, []byte) error
	Results() <-chan Result
	Close()
}
