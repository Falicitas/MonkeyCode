package proxy

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"log/slog"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/upstream"
)

type rejectionCapture struct {
	io.ReadCloser
	data    []byte
	readErr error
	gzip    bool
	ctx     context.Context
	logger  *slog.Logger
	pc      *proxyContext
	call    Call
}

func (c *rejectionCapture) Read(buffer []byte) (int, error) {
	n, err := c.ReadCloser.Read(buffer)
	if n > 0 && len(c.data) <= upstream.Limit {
		c.data = append(c.data, buffer[:min(n, upstream.Limit+1-len(c.data))]...)
	}
	if err != nil && err != io.EOF {
		c.readErr = err
	}
	return n, err
}

func (c *rejectionCapture) Close() error {
	data := c.data
	if c.gzip {
		reader, err := gzip.NewReader(bytes.NewReader(data))
		data = nil
		if err == nil {
			data, err = io.ReadAll(io.LimitReader(reader, upstream.Limit+1))
			err = errors.Join(err, reader.Close())
		}
		c.readErr = errors.Join(c.readErr, err)
	}
	attrs := upstream.BodyAttrs(data, c.pc.target.APIKey)
	closeErr := c.ReadCloser.Close()
	if err := errors.Join(c.readErr, closeErr); err != nil {
		attrs = append(attrs, slog.Any("error", err))
	}
	c.pc.logged.Do(func() {
		level, fields := c.pc.completionAttrs(c.ctx, c.call, nil, attrs...)
		c.logger.With(slog.GroupAttrs("", fields...)).Log(c.ctx, level, "模型调用完成")
	})
	return closeErr
}
