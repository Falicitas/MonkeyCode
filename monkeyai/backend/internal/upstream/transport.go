package upstream

import (
	"crypto/x509"
	"errors"
	"log/slog"
	"net"
	"strings"
	"syscall"
)

func TransportAttrs(err error, secrets ...string) []slog.Attr {
	if err == nil {
		return nil
	}
	attrs := []slog.Attr{slog.String("error", redactDetail(err.Error(), secrets...))}
	var coded interface{ DiagnosticCode() string }
	if errors.As(err, &coded) {
		if code := coded.DiagnosticCode(); code != "" {
			attrs = append(attrs, slog.String("code", code))
		}
	}
	if op, ok := errors.AsType[*net.OpError](err); ok && op.Op != "" {
		attrs = append(attrs, slog.String("net_op", strings.ReplaceAll(op.Op, " ", "_")))
	}
	if errno, ok := errors.AsType[syscall.Errno](err); ok {
		attrs = append(attrs, slog.Int("errno", int(errno)))
	}
	if network, ok := errors.AsType[net.Error](err); ok && network.Timeout() {
		attrs = append(attrs, slog.Bool("timeout", true))
	}
	if reason := tlsReason(err); reason != "" {
		attrs = append(attrs, slog.String("tls_reason", reason))
	}
	return attrs
}

func tlsReason(err error) string {
	var authority x509.UnknownAuthorityError
	var host x509.HostnameError
	var invalid x509.CertificateInvalidError
	switch {
	case errors.As(err, &host):
		return "hostname_mismatch"
	case errors.As(err, &authority):
		return "unknown_authority"
	case errors.As(err, &invalid) && invalid.Reason == x509.Expired:
		return "expired"
	case errors.As(err, &invalid):
		return "invalid"
	}
	return ""
}
