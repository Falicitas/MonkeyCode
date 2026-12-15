package web

import (
	"log/slog"
	"net/http"
	"regexp"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web/internal/i18n"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
)

// 中转链接把访问凭证放在路径中，只遮盖凭证段，保留设备 ID 和资源路径。
var relayGrant = regexp.MustCompile(`^(/(?:preview/[^/]+|endpoints/[^/]+/files|api/v1/endpoints/[^/]+/proxy/(?:files|cap|uploads))/)[^/]+`)

func requestPath(r *http.Request) string {
	if relayGrant.MatchString(r.URL.Path) {
		return relayGrant.ReplaceAllString(r.URL.Path, "$1[REDACTED]")
	}
	return r.URL.EscapedPath()
}

type Runtime struct {
	logger   *slog.Logger
	provider trace.TracerProvider
}

func New(logger *slog.Logger) *Runtime {
	return &Runtime{logger: logger, provider: sdktrace.NewTracerProvider(sdktrace.WithSampler(sdktrace.NeverSample()))}
}
func (s *Runtime) WithTracerProvider(provider trace.TracerProvider) *Runtime {
	s.provider = provider
	return s
}
func (s *Runtime) Middleware(next http.Handler) http.Handler {
	observed := logging.HTTPWithErrorResponder(s.logger, InternalResponse, requestPath)(next)
	tracer := s.provider.Tracer("monkeyai/web")
	return i18n.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := propagation.TraceContext{}.Extract(r.Context(), propagation.HeaderCarrier(r.Header))
		ctx, span := tracer.Start(ctx, r.Method, trace.WithSpanKind(trace.SpanKindServer))
		defer span.End()
		observed.ServeHTTP(w, r.WithContext(ctx))
	}))
}

func Middleware(next http.Handler) http.Handler { return New(slog.Default()).Middleware(next) }
