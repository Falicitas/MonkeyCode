package config

import (
	"bytes"
	"errors"
	"flag"
	"log/slog"
	"strings"
	"testing"
)

func TestLogLevelDefaultsAndOverrides(t *testing.T) {
	t.Setenv("MONKEYAI_DATABASE_URL", "postgres://test")
	for _, test := range []struct {
		name string
		env  string
		args []string
		want slog.Level
	}{
		{name: "默认 WARN", want: slog.LevelWarn},
		{name: "环境 INFO", env: "info", want: slog.LevelInfo},
		{name: "环境 DEBUG", env: "debug", want: slog.LevelDebug},
		{name: "参数覆盖环境", env: "error", args: []string{"--log-level=info"}, want: slog.LevelInfo},
		{name: "参数覆盖非法环境", env: "invalid", args: []string{"--log-level=debug"}, want: slog.LevelDebug},
		{name: "显式 WARN", env: "info", args: []string{"--log-level=warn"}, want: slog.LevelWarn},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("MONKEYAI_LOG_LEVEL", test.env)
			level, err := ParseLogLevel(test.args)
			if err != nil || level != test.want {
				t.Fatalf("日志构造级别 = %s，期望 %s: %v", level, test.want, err)
			}
			cfg, err := Load(test.args)
			if err != nil || cfg.LogLevel != test.want {
				t.Fatalf("业务配置级别 = %s，期望 %s: %v", cfg.LogLevel, test.want, err)
			}
		})
	}
}

func TestLogFormatDefaultsAndOverrides(t *testing.T) {
	t.Setenv("MONKEYAI_DATABASE_URL", "postgres://test")
	t.Setenv("MONKEYAI_LOG_LEVEL", "info")
	for _, tc := range []struct {
		name, env string
		args      []string
		want      string
	}{
		{"默认文本", "", nil, "text"},
		{"环境变量选择 JSON", " JSON ", nil, "json"},
		{"参数指定 JSON", "text", []string{"--log-format=json"}, "json"},
		{"参数指定文本", "json", []string{"--log-format=text"}, "text"},
		{"覆盖无效环境值", "invalid", []string{"--log-format", "TEXT"}, "text"},
		{"不误读参数值", "", []string{"--database-url", "--log-format=json"}, "text"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("MONKEYAI_LOG_FORMAT", tc.env)
			level, format, err := ParseLogging(tc.args)
			if err != nil || level != slog.LevelInfo || format != tc.want {
				t.Fatalf("启动日志配置异常：%v %q %v", level, format, err)
			}
			cfg, err := Load(tc.args)
			if err != nil || cfg.LogFormat != format || cfg.LogLevel != level {
				t.Fatalf("完整配置与启动日志配置不一致：%v %q %v", cfg.LogLevel, cfg.LogFormat, err)
			}
		})
	}
	t.Setenv("MONKEYAI_LOG_FORMAT", "private-secret")
	for _, args := range [][]string{nil, {"--log-format=private-secret"}, {"--log-format="}} {
		_, _, err := ParseLogging(args)
		if err == nil || strings.Contains(err.Error(), "private-secret") {
			t.Fatalf("无效日志格式应安全拒绝：%v", err)
		}
		if _, err := Load(args); err == nil || strings.Contains(err.Error(), "private-secret") {
			t.Fatalf("完整配置未安全拒绝无效格式：%v", err)
		}
	}
}

func TestParseLogLevelWithoutBusinessConfiguration(t *testing.T) {
	t.Setenv("MONKEYAI_DATABASE_URL", "")
	t.Setenv("MONKEYAI_SHUTDOWN_TIMEOUT", "invalid")
	t.Setenv("MONKEYAI_LOG_LEVEL", "warn")
	for _, test := range []struct {
		args []string
		want slog.Level
	}{
		{nil, slog.LevelWarn},
		{[]string{"--log-level", "debug", "--http-addr", ":9090"}, slog.LevelDebug},
		{[]string{"--database-url", "--log-level=debug"}, slog.LevelWarn},
		{[]string{"--log-level=error"}, slog.LevelError},
	} {
		level, err := ParseLogLevel(test.args)
		if err != nil || level != test.want {
			t.Fatalf("%v: %v %v", test.args, level, err)
		}
	}
	if _, err := ParseLogLevel([]string{"--help"}); !errors.Is(err, flag.ErrHelp) {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"--log-level=private-secret"}, {"--unknown=private-secret"}, {"private-secret"}, {"--shutdown-timeout=private-secret"}} {
		_, err := ParseLogLevel(args)
		if err == nil || strings.Contains(err.Error(), "private-secret") {
			t.Fatalf("unsafe error: %v", err)
		}
	}
}

func TestHelpDoesNotIncludeEnvironmentSecrets(t *testing.T) {
	t.Setenv("MONKEYAI_DATABASE_URL", "postgres://private-secret")
	t.Setenv("MONKEYAI_LOG_LEVEL", "error")
	t.Setenv("MONKEYAI_LOG_FORMAT", "private-secret")
	var output bytes.Buffer
	PrintUsage(&output)
	if strings.Contains(output.String(), "private-secret") || !strings.Contains(output.String(), "-log-level") || !strings.Contains(output.String(), `(default "WARN")`) || !strings.Contains(output.String(), "-log-format") || !strings.Contains(output.String(), `(default "text")`) {
		t.Fatal(output.String())
	}
}
