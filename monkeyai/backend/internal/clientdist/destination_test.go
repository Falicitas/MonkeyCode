package clientdist

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/enginehost"
)

func TestStorageAddresses(t *testing.T) {
	const bucket = "client-releases"
	const public = "https://client-releases.oss-cn-hangzhou.aliyuncs.com/"
	const write = "https://client-releases.s3.oss-cn-hangzhou.aliyuncs.com/"
	for _, tc := range []struct {
		name              string
		d                 Destination
		put, root, region string
	}{
		{"桶地址", Destination{Endpoint: public + "/public//dev///"}, write + "public/dev/", public + "public/dev/", "cn-hangzhou"},
		{"杭州服务端点分项填写", Destination{Endpoint: "https://oss-cn-hangzhou.aliyuncs.com/", Bucket: bucket, Prefix: "/public//dev/"}, write + "public/dev/", public + "public/dev/", "cn-hangzhou"},
		{"自建服务端点", Destination{Endpoint: "https://oss-cn-demo-aliyuncs.com", Bucket: bucket}, "https://oss-cn-demo-aliyuncs.com/client-releases/", "https://oss-cn-demo-aliyuncs.com/client-releases/", "us-east-1"},
		{"内网服务端点", Destination{Endpoint: "https://s3.oss-cn-hangzhou-internal.aliyuncs.com///", Bucket: bucket, Prefix: "/public//dev/", Region: "hangzhou"}, "https://client-releases.s3.oss-cn-hangzhou-internal.aliyuncs.com/public/dev/", public + "public/dev/", "cn-hangzhou"},
		{"兼容端点路径桶", Destination{Endpoint: "https://s3.oss-cn-hangzhou.aliyuncs.com/" + bucket}, write, public, "cn-hangzhou"},
		{"空前缀", Destination{Endpoint: public, Prefix: "///"}, write, public, "cn-hangzhou"},
		{"下载域名", Destination{Endpoint: public + "public/dev", DownloadBase: "https://cdn.example.test//dist/"}, write + "public/dev/", "https://cdn.example.test/dist/public/dev/", "cn-hangzhou"},
		{"已有完整前缀", Destination{Endpoint: public + "public/dev/", DownloadBase: "https://cdn.example.test//dist/public//dev"}, write + "public/dev/", "https://cdn.example.test/dist/public/dev/", "cn-hangzhou"},
		{"通用路径桶", Destination{Endpoint: "https://s3.example.test:9443//client-releases//client-releases///"}, "https://s3.example.test:9443/client-releases/client-releases/", "https://s3.example.test:9443/client-releases/client-releases/", "us-east-1"},
		{"旧版映射", Destination{Endpoint: "https://s3.example.test/gateway/", Bucket: bucket, Prefix: "releases", Region: "local", Root: "https://cdn.example.test/offline/"}, "https://s3.example.test/gateway/client-releases/releases/", "https://cdn.example.test/offline/", "local"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := tc.d
			d.Kind, d.Access = "oss", "fixture"
			s, err := newStore(d, "fixture", "")
			if err != nil {
				t.Fatal(err)
			}
			key := strings.TrimLeft(s.prefix+"/probe", "/")
			req, err := s3.NewPresignClient(s.api).PresignPutObject(t.Context(), &s3.PutObjectInput{Bucket: &s.bucket, Key: &key})
			if err != nil {
				t.Fatal(err)
			}
			u, err := url.Parse(req.URL)
			if err != nil {
				t.Fatal(err)
			}
			if got := u.Scheme + "://" + u.Host + u.Path; got != tc.put+"probe" || s.root != tc.root || !strings.Contains(u.Query().Get("X-Amz-Credential"), "/"+tc.region+"/s3/") {
				t.Errorf("写入 %s，下载 %s，签名地域 %s", got, s.root, s.api.Options().Region)
			}
		})
	}
}

func TestLegacyStorageSecret(t *testing.T) {
	const original = `{"kind":"oss","endpoint":"https://oss-cn-hangzhou.aliyuncs.com","region":"cn-hangzhou","bucket":"client-releases","prefix":"public/dev","download_root":"https://cdn.example.test/packages/","access_key":"fixture"}`
	svc := New(nil, nil, "", t.TempDir())
	key, err := enginehost.EnrollmentKey(svc.keyfile)
	if err != nil {
		t.Fatal(err)
	}
	aead, err := crypt(key)
	if err != nil {
		t.Fatal(err)
	}
	state := State{secret: aead.Seal(nil, nil, []byte("fixture"), []byte(original))}
	if err := json.Unmarshal([]byte(original), &state.Destination); err != nil {
		t.Fatal(err)
	}
	s, err := svc.storage(state)
	if err != nil {
		t.Fatal(err)
	}
	if s.root != "https://cdn.example.test/packages/" || s.api.Options().UsePathStyle {
		t.Fatalf("旧版下载地址或阿里云寻址不正确：%s", s.root)
	}
}

func TestCombinedAddressForForm(t *testing.T) {
	old := Destination{Kind: "oss", Access: "fixture", Endpoint: "https://client-releases.oss-cn-hangzhou.aliyuncs.com//public/dev/", Root: "https://cdn.example.test/files/"}
	form := old.forForm()
	if form.Endpoint != "https://s3.oss-cn-hangzhou.aliyuncs.com" || form.Bucket != "client-releases" || form.Prefix != "public/dev" || form.Root != old.Root || form.Region != "" {
		t.Fatalf("旧配置未正确拆分：%+v", form)
	}
	a, _, err := old.resolve()
	b, _, err2 := form.resolve()
	if err != nil || err2 != nil || a != b {
		t.Fatal("拆分字段改变了存储目标")
	}
}

func TestRejectInvalidStorageAddresses(t *testing.T) {
	for _, d := range []Destination{
		{Endpoint: "https://s3.example.test"},
		{Endpoint: "http://s3.example.test/bucket"},
		{Endpoint: "https://s3.example.test/bucket//%2e%2e/path"},
		{Endpoint: "https://s3.example.test/bucket?x=1"},
		{Endpoint: "https://id:secret@s3.example.test/bucket"},
		{Endpoint: "https://s3.example.test/bucket", DownloadBase: "https://cdn.example.test/#x"},
		{Endpoint: "https://s3.example.test/bucket", Root: "https://old.example.test/", DownloadBase: "https://new.example.test/"},
		{Endpoint: "https://first.oss-cn-hangzhou.aliyuncs.com", Bucket: "second"},
	} {
		d.Kind, d.Access = "oss", "fixture"
		if _, _, err := d.resolve(); err == nil {
			t.Errorf("未拒绝无效配置：%+v", d)
		}
	}
}
