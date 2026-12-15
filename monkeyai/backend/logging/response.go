package logging

import "context"

type responseLog struct {
	code, message string
	detail        string
	cause         error
}

func ResponseError(ctx context.Context, code, message string) {
	if state, ok := ctx.Value(contextKey{}).(*observation); ok {
		state.mu.Lock()
		state.response.code, state.response.message = code, message
		state.mu.Unlock()
	}
}

// ResponseDetail 只供本次 HTTP 响应日志使用，不改写客户端提示或其他业务日志。
func ResponseDetail(ctx context.Context, message string, cause error) {
	if state, ok := ctx.Value(contextKey{}).(*observation); ok {
		state.mu.Lock()
		state.response.detail, state.response.cause = message, cause
		state.mu.Unlock()
	}
}

func (state *observation) responseInfo() responseLog {
	state.mu.Lock()
	defer state.mu.Unlock()
	return state.response
}
