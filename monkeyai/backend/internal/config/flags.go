package config

import (
	"errors"
	"flag"
	"io"
	"log/slog"
	"strings"
	"time"
)

func startupFlags(cfg *Config, level *string) *flag.FlagSet {
	flags := flag.NewFlagSet("monkeyai-server", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	flags.IntVar(&cfg.EndpointMaxConnections, "endpoint-max-connections", cfg.EndpointMaxConnections, "端点连接总上限（含等待握手）")
	flags.StringVar(&cfg.Addr, "http-addr", cfg.Addr, "HTTP 监听地址")
	flags.StringVar(&cfg.PprofAddr, "pprof-addr", cfg.PprofAddr, "pprof 监听地址")
	flags.DurationVar(&cfg.ShutdownTimeout, "shutdown-timeout", cfg.ShutdownTimeout, "优雅退出超时时间")
	flags.StringVar(&cfg.URL, "database-url", cfg.URL, "PostgreSQL 连接地址")
	flags.StringVar(&cfg.PublicURL, "public-url", cfg.PublicURL, "统一对外访问地址")
	flags.StringVar(level, "log-level", *level, "日志级别")
	flags.StringVar(&cfg.LogFormat, "log-format", cfg.LogFormat, "日志输出格式：json 或 text")
	return flags
}

func parseFlags(args []string, cfg *Config) error {
	level := envOr("MONKEYAI_LOG_LEVEL", defaultLogLevel.String())
	cfg.LogFormat = envOr("MONKEYAI_LOG_FORMAT", defaultLogFormat)
	flags := startupFlags(cfg, &level)
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return flag.ErrHelp
		}
		return errors.New("启动参数无效，请使用 --help 查看用法")
	}
	if flags.NArg() != 0 {
		return errors.New("无法识别的启动参数，请使用 --help 查看用法")
	}
	if err := cfg.LogLevel.UnmarshalText([]byte(level)); err != nil {
		return errors.New("日志级别无效")
	}
	cfg.LogFormat = strings.ToLower(strings.TrimSpace(cfg.LogFormat))
	if cfg.LogFormat != "json" && cfg.LogFormat != "text" {
		return errors.New("日志输出格式无效，请使用 json 或 text")
	}
	return nil
}

// ParseLogging 在加载业务配置前读取日志级别和输出格式。
func ParseLogging(args []string) (slog.Level, string, error) {
	var cfg Config
	if err := parseFlags(args, &cfg); err != nil {
		return 0, "", err
	}
	return cfg.LogLevel, cfg.LogFormat, nil
}

func ParseLogLevel(args []string) (slog.Level, error) {
	level, _, err := ParseLogging(args)
	return level, err
}

// PrintUsage uses static defaults, never secrets from the current environment.
func PrintUsage(output io.Writer) {
	cfg := Config{HTTP: HTTP{Addr: ":8080", PprofAddr: "127.0.0.1:6060", ShutdownTimeout: 10 * time.Second},
		EndpointMaxConnections: 1000, PublicURL: "http://localhost:8080", LogFormat: defaultLogFormat}
	level := defaultLogLevel.String()
	flags := startupFlags(&cfg, &level)
	flags.SetOutput(output)
	if _, err := io.WriteString(output, "用法: monkeyai-server [启动参数]\n      monkeyai-server reset [--database-url PostgreSQL连接地址]\n\nreset: 重置 admin@baizhi.cloud 的密码；未找到时提示填写管理员邮箱，成功后输出账号密码。\n\n启动参数:\n"); err != nil {
		slog.With("error", err, "module", "config").Error("写入输出失败")
	}
	flags.PrintDefaults()
}
