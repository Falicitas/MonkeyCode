package clientdist

import (
	"errors"
	"net/url"
	"regexp"
	"strings"
)

var aliyunHost = regexp.MustCompile(`^(?:s3[.]|(?:([a-z0-9-]+)[.])(?:s3[.])?)?oss-([a-z0-9-]+)[.]aliyuncs[.]com$`)
var aliyunBucket = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)

func trimSlashes(s string) string {
	return strings.Join(strings.FieldsFunc(s, func(r rune) bool { return r == '/' }), "/")
}

func withPrefix(base, prefix string) string {
	if prefix == "" || strings.HasSuffix("/"+base, "/"+prefix) {
		return base
	}
	return strings.TrimRight(base, "/") + "/" + prefix
}

func storageURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "?#\\") {
		return nil, errors.New("存储地址须为不含凭据、查询参数或片段的 HTTPS 地址")
	}
	p := trimSlashes(u.Path)
	if p != "" && !safeName(p) {
		return nil, errors.New("存储地址路径无效")
	}
	u.Path, u.RawPath = strings.TrimRight("/"+p, "/"), ""
	return u, nil
}

// 旧版允许只填完整桶地址；编辑时拆成独立字段，不回填推导出的下载地址或区域。
func (d Destination) forForm() Destination {
	if d.Kind == "oss" && d.Bucket == "" {
		if v, _, err := d.resolve(); err == nil {
			d.Endpoint, d.Bucket, d.Prefix = v.Endpoint, v.Bucket, v.Prefix
		}
	}
	return d
}

// 仅解析运行时副本；原始配置同时是已保存密钥的加密关联数据。
func (d Destination) resolve() (Destination, bool, error) {
	if d.Kind == "instance" {
		if d != (Destination{Kind: "instance"}) {
			return d, true, errors.New("实例存储不接受外部参数")
		}
		return d, true, nil
	}
	if d.Kind != "oss" || strings.TrimSpace(d.Access) == "" {
		return d, false, errors.New("请选择存储方式并填写访问密钥标识")
	}
	u, err := storageURL(d.Endpoint)
	if err != nil {
		return d, false, err
	}
	base := *u
	d.Bucket = strings.TrimSpace(d.Bucket)
	prefix := trimSlashes(strings.TrimSpace(d.Prefix))
	m := aliyunHost.FindStringSubmatch(strings.ToLower(u.Hostname()))
	pathStyle := m == nil || (u.Port() != "" && u.Port() != "443")
	if !pathStyle {
		bucket, endpointRegion := m[1], m[2]
		if bucket != "" && d.Bucket != "" && bucket != d.Bucket {
			return d, false, errors.New("存储地址中的桶名与配置不一致")
		}
		if bucket != "" {
			d.Bucket = bucket
		}
		p := strings.Trim(u.Path, "/")
		if d.Bucket == "" {
			d.Bucket, p, _ = strings.Cut(p, "/")
		}
		if !aliyunBucket.MatchString(d.Bucket) {
			return d, false, errors.New("请提供有效的阿里云 OSS 桶名或桶地址")
		}
		d.Prefix = strings.TrimLeft(withPrefix(p, prefix), "/")
		d.Region = strings.TrimSuffix(endpointRegion, "-internal")
		u.Host, u.Path = "s3.oss-"+endpointRegion+".aliyuncs.com", ""
		base.Host, base.Path = d.Bucket+".oss-"+d.Region+".aliyuncs.com", ""
	} else {
		if d.Bucket == "" {
			var p string
			d.Bucket, p, _ = strings.Cut(strings.Trim(u.Path, "/"), "/")
			u.Path = ""
			prefix = strings.TrimLeft(withPrefix(p, prefix), "/")
		}
		base.Path = u.Path + "/" + d.Bucket
		d.Prefix = prefix
		if d.Region == "" {
			d.Region = "us-east-1"
		}
	}
	if !safeName(d.Bucket) || strings.Contains(d.Bucket, "/") || d.Prefix != "" && !safeName(d.Prefix) {
		return d, false, errors.New("请提供桶地址或填写桶名；路径不能包含 . 或 ..")
	}
	d.Endpoint = u.String()
	switch {
	case d.Root != "" && d.DownloadBase != "":
		return d, false, errors.New("下载根地址与下载域名不能同时设置")
	case d.Root != "":
		// 旧的下载根可能是映射到前缀的 CDN 路径，不能再次追加对象前缀。
		if !validEndpoint(d.Root, true) || !strings.HasSuffix(d.Root, "/") {
			root, err := storageURL(d.Root)
			if err != nil {
				return d, false, err
			}
			d.Root = root.String() + "/"
		}
	default:
		if d.DownloadBase != "" {
			custom, err := storageURL(d.DownloadBase)
			if err != nil {
				return d, false, err
			}
			base = *custom
			base.Path = withPrefix(base.Path, d.Prefix)
		} else if d.Prefix != "" {
			base.Path += "/" + d.Prefix
		}
		d.Root = base.String() + "/"
	}
	return d, pathStyle, nil
}
