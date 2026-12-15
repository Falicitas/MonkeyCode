package httpapi

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
)

type Pinger interface{ Ping(context.Context) error }

type dependencyError struct {
	name  string
	cause error
}

func (e *dependencyError) Error() string { return e.name + ": " + e.cause.Error() }
func (e *dependencyError) Unwrap() error { return e.cause }

func Dependency(name string, err error) error {
	if err == nil {
		return nil
	}
	return &dependencyError{name, err}
}

func New(logger *slog.Logger, database Pinger, admin, agent, auth http.Handler) http.Handler {
	logger = logging.WithRequestFields(logger)
	router := chi.NewRouter()
	router.NotFound(web.NotFound)
	router.MethodNotAllowed(web.MethodNotAllowed)
	write := func(w http.ResponseWriter, r *http.Request, body string) {
		if _, err := io.WriteString(w, body); err != nil && r.Context().Err() == nil {
			logger.With("error", err, "event", "http.response.failed").WarnContext(r.Context(), "写入 HTTP 响应失败")
		}
	}
	router.Get("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		write(w, r, "{\"status\":\"ok\"}\n")
	})
	router.Get("/readyz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if err := database.Ping(r.Context()); err != nil {
			dep, ok := errors.AsType[*dependencyError](err)
			if ok && dep.name == "endpoint" {
				logging.Expected(r.Context())
			} else {
				failure := logger.With("error", err, "event", "readiness.failed")
				if ok {
					failure = failure.With("dependency", dep.name)
				}
				failure.ErrorContext(r.Context(), "服务就绪检查失败")
			}
			w.WriteHeader(http.StatusServiceUnavailable)
			write(w, r, "{\"status\":\"unavailable\"}\n")
			return
		}
		write(w, r, "{\"status\":\"ok\"}\n")
	})
	router.Mount("/api/admin/v1", admin)
	router.Mount("/api/v1", agent)
	router.Mount("/api/auth/v1", auth)
	return router
}
