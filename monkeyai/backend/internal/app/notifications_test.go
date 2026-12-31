package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/config"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rootgroup"
)

func TestNotificationCenter(t *testing.T) {
	ctx := t.Context()
	pool := designAppDatabase(t)
	var imageObjects sync.Map
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case "PUT":
			data, _ := io.ReadAll(r.Body)
			imageObjects.Store(r.URL.Path, data)
		case "GET":
			if data, ok := imageObjects.Load(r.URL.Path); ok {
				w.Write(data.([]byte))
				return
			}
			w.WriteHeader(404)
			return
		}
		w.WriteHeader(200)
	}))
	t.Cleanup(storage.Close)
	t.Setenv("MONKEYAI_S3_ENDPOINT", storage.URL)
	t.Setenv("MONKEYAI_S3_ACCESS_KEY", "test")
	t.Setenv("MONKEYAI_S3_SECRET_KEY", "test")
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	ids := map[string]string{}
	for name, role := range map[string]string{"admin": "admin", "alice": "user", "bob": "user", "outsider": "user", "inactive": "user"} {
		uid := resource.ID()
		ids[name] = uid
		exec("INSERT INTO users(id,name,email,role) VALUES($1,$2,$3,$4)", uid, name, name+"@example.test", role)
		hash := fmt.Sprintf("%x", sha256.Sum256([]byte(name)))
		exec("INSERT INTO browser_sessions(user_id,token_hash,authentication_method,expires_at) VALUES($1,$2,'password',now()+interval '1 hour')", uid, hash)
		exec("INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at) VALUES($1,'test',$2,$3,now()+interval '1h',now()+interval '2h')", uid, hash, name)
	}
	exec("UPDATE users SET status='disabled',disabled_at=now() WHERE id=$1", ids["inactive"])
	exec("UPDATE oauth_grants SET purpose='runtime' WHERE user_id=$1", ids["admin"])
	parent, child, leaf, empty := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	exec("INSERT INTO groups(id,name,parent_id) VALUES($1,'parent',NULL),($2,'child',$1),($3,'leaf',$2),($4,'empty',NULL)", parent, child, leaf, empty)
	exec("INSERT INTO group_users(group_id,user_id,assigned_by_user_id) VALUES($1,$2,$3),($1,$4,$3),($1,$5,$3)", leaf, ids["alice"], ids["admin"], ids["bob"], ids["inactive"])

	handler, err := newApplicationHandler(ctx, slog.New(slog.NewTextHandler(io.Discard, nil)), pool, config.Config{PublicURL: "https://notify.example", RuntimeStateDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}

	const admin = "/api/admin/v1/notifications/"
	const mine = "/api/v1/notifications/"
	type obj = resource.Object
	request := func(method, path, user string, body obj) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req := httptest.NewRequest(method, path, &buf)
		req.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(path, "/api/admin/") {
			req.AddCookie(&http.Cookie{Name: "monkeyai_session", Value: user})
		} else {
			req.Header.Set("Authorization", "Bearer "+user)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	check := func(res *httptest.ResponseRecorder, want int) obj {
		t.Helper()
		if res.Code != want {
			t.Fatalf("got %d, want %d: %s", res.Code, want, res.Body)
		}
		if want == 204 {
			if res.Body.Len() != 0 {
				t.Fatalf("204 with body: %s", res.Body)
			}
			return nil
		}
		var out obj
		if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
			t.Fatalf("%v: %s", err, res.Body)
		}
		return out
	}
	call := func(method, path, user string, body obj, status int) obj {
		t.Helper()
		return check(request(method, path, user, body), status)
	}
	var imageBytes bytes.Buffer
	if err := png.Encode(&imageBytes, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	upload := func(user string) *httptest.ResponseRecorder {
		var data bytes.Buffer
		form := multipart.NewWriter(&data)
		file, err := form.CreateFormFile("file", "clipboard.png")
		if err != nil {
			t.Fatal(err)
		}
		file.Write(imageBytes.Bytes())
		form.Close()
		req := httptest.NewRequest("POST", admin+"images/upload", &data)
		req.Header.Set("Content-Type", form.FormDataContentType())
		req.AddCookie(&http.Cookie{Name: "monkeyai_session", Value: user})
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	check(upload("alice"), 403)
	uploaded := check(upload("admin"), 201).String("url")
	imageURL, err := url.Parse(uploaded)
	if err != nil {
		t.Fatal(err)
	}
	imagePath := imageURL.Path
	// A draft image is not accessible to members, and runtime credentials are rejected.
	call("GET", imagePath, "alice", nil, 404)
	call("GET", imagePath, "admin", nil, 403)
	publishedImage := call("POST", admin+"create", "admin", obj{"request_id": "image-test", "title": "Image test", "body": "![](" + uploaded + ")", "user_ids": []string{ids["alice"]}, "group_ids": []string{}}, 201)
	media := request("GET", imagePath, "alice", nil)
	if media.Code != 200 || media.Header().Get("Content-Type") != "image/png" || !bytes.Equal(media.Body.Bytes(), imageBytes.Bytes()) {
		t.Fatal(media.Code, media.Body)
	}
	call("GET", imagePath, "outsider", nil, 404)
	call("PATCH", admin+"edit", "admin", obj{"id": publishedImage.String("id"), "body": "![](https://NOTIFY.example:443" + imagePath + ")"}, 204)
	if got := request("GET", imagePath, "alice", nil); got.Code != 200 || !bytes.Equal(got.Body.Bytes(), imageBytes.Bytes()) {
		t.Fatalf("equivalent image origin: %d", got.Code)
	}
	call("DELETE", admin+"delete", "admin", obj{"id": publishedImage.String("id")}, 204)
	call("GET", imagePath, "alice", nil, 404)

	for method, path := range map[string]string{"GET": "list", "PATCH": "edit", "POST": "create", "DELETE": "delete"} {
		call(method, admin+path, "alice", nil, 403)
	}
	call("GET", admin+"detail", "alice", nil, 403)
	call("GET", mine+"list", "admin", nil, 403)
	call("PUT", mine+"read-all", "admin", nil, 403)
	call("GET", mine+"detail", "admin", nil, 403)
	call("GET", mine+"stats", "admin", nil, 403)
	call("GET", mine+"stats?user_id="+ids["bob"], "alice", nil, 400)
	assertUnread := func(user string, want int) {
		t.Helper()
		got := call("GET", mine+"stats", user, nil, 200)
		if got["unread_count"] != float64(want) {
			t.Fatalf("%s stats: got %v, want unread_count=%d", user, got, want)
		}
	}
	call("GET", mine+"list?user_id="+ids["bob"], "alice", nil, 400)
	call("PUT", mine+"read-all", "alice", obj{"user_id": ids["bob"]}, 400)
	call("GET", admin+"list?keyword=%00", "admin", nil, 400)
	for _, query := range []string{"kind=unknown", "page=0", "page_size=101"} {
		call("GET", mine+"list?"+query, "alice", nil, 400)
		call("GET", admin+"list?"+query, "admin", nil, 400)
	}

	input := func(users, groups []string) obj {
		return obj{"request_id": "first", "title": "  Release 100%  ", "body": "  ![demo](https://notify.example/demo.png)  ", "user_ids": users, "group_ids": groups}
	}
	for _, bad := range []obj{
		input(nil, []string{parent}), input([]string{}, []string{}), input([]string{}, []string{empty}),
		input([]string{ids["inactive"]}, []string{parent}), input([]string{resource.ID()}, []string{rootgroup.ID}),
		input([]string{ids["alice"]}, []string{resource.ID(), rootgroup.ID}),
	} {
		call("POST", admin+"create", "admin", bad, 400)
	}
	draft := input([]string{ids["alice"], ids["alice"]}, []string{leaf, parent, parent})
	responses := make(chan *httptest.ResponseRecorder, 4)
	for range cap(responses) {
		go func() { responses <- request("POST", admin+"create", "admin", draft) }()
	}
	created := check(<-responses, 201)
	id := created.String("id")
	if id == "" || created.Int("recipient_count") != 2 {
		t.Fatal(created)
	}
	for i := 1; i < cap(responses); i++ {
		if got := check(<-responses, 201); got.String("id") != id || got.Int("recipient_count") != 2 {
			t.Fatal(got)
		}
	}
	changed := input([]string{ids["alice"]}, []string{leaf, parent})
	changed["title"] = "Different title"
	call("POST", admin+"create", "admin", changed, 409)
	call("POST", admin+"create", "admin", input([]string{ids["alice"]}, []string{}), 409)
	if got := call("GET", admin+"list?kind=announcement&keyword=release%20100%25", "admin", nil, 200); got.Int("total") != 1 || got["items"].([]any)[0].(map[string]any)["read_count"] != float64(0) {
		t.Fatal(got)
	}
	if got := call("GET", admin+"list?kind=feedback", "admin", nil, 200); got.Int("total") != 0 || len(got["items"].([]any)) != 0 {
		t.Fatal(got)
	}
	filtered := admin + "list?recipient_id=" + ids["bob"]
	call("GET", admin+"list?recipient_id=invalid", "admin", nil, 400)
	call("GET", filtered+"&recipient_id="+ids["alice"], "admin", nil, 400)
	call("GET", filtered, "bob", nil, 403)
	for _, path := range []string{admin + "list?recipient_id=" + ids["outsider"], filtered + "&kind=feedback", filtered + "&keyword=missing"} {
		if got := call("GET", path, "admin", nil, 200); got.Int("total") != 0 || len(got["items"].([]any)) != 0 {
			t.Fatal(got)
		}
	}
	got := call("GET", filtered+"&kind=announcement&keyword=release&page_size=1", "admin", nil, 200)
	if got.Int("total") != 1 || len(got["items"].([]any)) != 1 {
		t.Fatal(got)
	}
	summary := got["items"].([]any)[0].(map[string]any)
	if summary["id"] != id || summary["recipient_count"] != float64(2) {
		t.Fatal(summary)
	}
	assertUnread("bob", 1)
	assertUnread("outsider", 0)
	detail := "detail?id=" + id
	call("GET", mine+detail, "outsider", nil, 404)
	recipients := admin + "recipients/list?id=" + id
	call("GET", recipients, "alice", nil, 403)
	call("GET", admin+"recipients/list", "admin", nil, 400)
	call("GET", recipients+"&page_size=101", "admin", nil, 400)
	initial := call("GET", admin+detail, "admin", nil, 200)
	if _, exists := initial["recipients"]; exists || initial.String("title") != "Release 100%" || initial["read_count"] != float64(0) || initial.String("body") != strings.TrimSpace(draft.String("body")) {
		t.Fatalf("unexpected detail: %v", initial)
	}
	seen := map[string]bool{}
	for i := 1; i <= 2; i++ {
		out := call("GET", recipients+fmt.Sprintf("&page_size=1&page=%d", i), "admin", nil, 200)
		items := out["items"].([]any)
		if len(items) != 1 || out.Int("total") != 2 || out.Int("page") != int64(i) || out.Int("page_size") != 1 {
			t.Fatal(out)
		}
		if items[0].(map[string]any)["read_at"] != nil {
			t.Fatalf("new notification should be unread: %v", out)
		}
		seen[items[0].(map[string]any)["user_id"].(string)] = true
	}
	if !seen[ids["alice"]] || !seen[ids["bob"]] {
		t.Fatal(seen)
	}
	if got := call("GET", mine+"list", "bob", nil, 200); got.Int("total") != 1 || got["items"].([]any)[0].(map[string]any)["read_at"] != nil {
		t.Fatal(got)
	}
	for range cap(responses) {
		go func() { responses <- request("GET", mine+detail, "bob", nil) }()
	}
	firstRead := ""
	for range cap(responses) {
		got := check(<-responses, 200)
		if firstRead == "" {
			firstRead = got.String("read_at")
		}
		if firstRead == "" || got.String("read_at") != firstRead || got.String("body") != strings.TrimSpace(draft.String("body")) {
			t.Fatal(got)
		}
	}

	assertUnread("bob", 0)
	assertUnread("alice", 1)
	if out := call("GET", admin+detail, "admin", nil, 200); out["read_count"] != float64(1) || out.Int("recipient_count") != 2 {
		t.Fatalf("read total must cover all pages: %v", out)
	}
	for i := 1; i <= 2; i++ {
		out := call("GET", recipients+fmt.Sprintf("&page_size=1&page=%d", i), "admin", nil, 200)
		member := out["items"].([]any)[0].(map[string]any)
		if i == 1 {
			if member["user_id"] != ids["bob"] || member["read_at"] != firstRead {
				t.Fatalf("read timestamp: %v", member)
			}
		} else if member["user_id"] != ids["alice"] || member["read_at"] != nil {
			t.Fatalf("admin detail must not mark recipient read: %v", member)
		}
	}

	for _, bad := range []obj{{"id": id}, {"id": id, "title": " "}, {"id": id, "title": nil, "body": "test"}, {"id": id, "user_ids": []string{}}, {"id": id, "body": "![](https://other.example/image.png)"}} {
		call("PATCH", admin+"edit", "admin", bad, 400)
	}
	call("PATCH", admin+"edit", "admin", obj{"id": id, "body": " **new** "}, 204)
	after := call("GET", mine+detail, "bob", nil, 200)
	if after.String("read_at") != firstRead || after.String("title") != "Release 100%" || after.String("body") != "**new**" {
		t.Fatal(after)
	}
	all := input([]string{}, []string{rootgroup.ID})
	all["request_id"] = "everyone"
	everyone := call("POST", admin+"create", "admin", all, 201)
	if everyone.Int("recipient_count") != 4 {
		t.Fatal(everyone)
	}
	if got := call("PUT", mine+"read-all", "bob", nil, 200); got.Int("updated_count") != 1 {
		t.Fatal(got)
	}
	if got := call("PUT", mine+"read-all", "bob", nil, 200); got.Int("updated_count") != 0 {
		t.Fatal(got)
	}
	assertUnread("bob", 0)
	assertUnread("alice", 2)
	for range 2 {
		call("DELETE", admin+"delete", "admin", obj{"id": id}, 204)
	}
	assertUnread("alice", 1)
	call("DELETE", admin+"delete", "admin", obj{"id": resource.ID()}, 404)
	call("GET", admin+detail, "admin", nil, 404)
	call("GET", recipients, "admin", nil, 404)
	call("GET", mine+detail, "alice", nil, 404)
	call("PATCH", admin+"edit", "admin", obj{"id": id, "title": "new"}, 404)
	retry := input([]string{ids["alice"]}, []string{parent, leaf})
	retry["title"] = "Release 100%"
	if got := call("POST", admin+"create", "admin", retry, 201); got.String("id") != id || got.Int("recipient_count") != 2 {
		t.Fatal(got)
	}
	if got := call("PUT", mine+"read-all", "alice", nil, 200); got.Int("updated_count") != 1 {
		t.Fatal(got)
	}
	out := call("GET", admin+"recipients/list?id="+everyone.String("id"), "admin", nil, 200)
	for i, name := range []string{"alice", "bob"} {
		member := out["items"].([]any)[i].(map[string]any)
		if member["user_id"] != ids[name] || member["read_at"] == nil {
			t.Fatalf("expected latest readers first: %v", out)
		}
	}
	if got := call("GET", mine+"list", "alice", nil, 200); got.Int("total") != 1 {
		t.Fatal(got)
	}
	if got := call("GET", admin+"list", "admin", nil, 200); got.Int("total") != 1 {
		t.Fatal(got)
	}
	var untouched bool
	if err := pool.QueryRow(ctx, "SELECT read_at IS NULL FROM notification_recipients WHERE notification_id=$1 AND user_id=$2", id, ids["alice"]).Scan(&untouched); err != nil || !untouched {
		t.Fatal(untouched, err)
	}

	// Audit stores only submitted IDs. Each oversized array is redacted independently.
	many := make([]string, 101)
	for i := range many {
		many[i] = ids["alice"]
	}
	large := input(many, []string{parent})
	large["request_id"] = "large"
	res := request("POST", admin+"create", "admin", large)
	check(res, 201)
	var params string
	if err := pool.QueryRow(ctx, "SELECT request_params::text FROM audits WHERE request_id=$1 AND target_type='notifications' AND action='create' AND result='success'", res.Header().Get("X-Request-ID")).Scan(&params); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(params, parent) || strings.Contains(params, ids["alice"]) || strings.Contains(params, ids["outsider"]) || strings.Contains(params, "Release") || strings.Contains(params, "demo.png") {
		t.Fatal(params)
	}

	// The client can filter a single page, but marking all read spans every source and page.
	feedbackID := resource.ID()
	exec("INSERT INTO feedbacks(id,user_id,category,platform,state,request_hash) VALUES($1,$2,'bug','web','new','test')", feedbackID, ids["alice"])
	call("PATCH", "/api/admin/v1/feedback/"+feedbackID, "admin", obj{"state": "resolved"}, 200)
	feedbackPage := call("GET", mine+"list?kind=feedback&page_size=1", "alice", nil, 200)
	if feedbackPage.Int("total") != 1 {
		t.Fatal(feedbackPage)
	}
	feedback := feedbackPage["items"].([]any)[0].(map[string]any)
	if feedback["source_id"] != feedbackID || feedback["read_at"] != nil {
		t.Fatal(feedback)
	}

	assertUnread("alice", 2)
	// Open and read-all can race. Exactly the two remaining unread rows should be changed.
	path := mine + "detail?id=" + feedback["id"].(string)
	opened := make(chan *httptest.ResponseRecorder, 1)
	go func() { opened <- request("GET", path, "alice", nil) }()
	updated := call("PUT", mine+"read-all", "alice", nil, 200).Int("updated_count")
	first := check(<-opened, 200)
	if (updated != 1 && updated != 2) || first.String("read_at") == "" {
		t.Fatal(updated, first)
	}
	call("PATCH", admin+"edit", "admin", obj{"id": feedback["id"], "title": "新标题"}, 204)
	if got := call("GET", path, "alice", nil, 200); got.String("read_at") != first.String("read_at") || got.String("title") != "新标题" || got.String("body") != first.String("body") {
		t.Fatal(got)
	}
	if got := call("PUT", mine+"read-all", "alice", nil, 200); got.Int("updated_count") != 0 {
		t.Fatal(got)
	}
	call("DELETE", admin+"delete", "admin", obj{"id": feedback["id"]}, 204)
	if got := call("GET", "/api/admin/v1/feedback/"+feedbackID, "admin", nil, 200); got.String("state") != "resolved" {
		t.Fatal(got)
	}
	var auditCount int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM audits WHERE target_type='notifications' AND action IN ('update','delete') AND result='success' AND actor_user_id=$1", ids["admin"]).Scan(&auditCount); err != nil || auditCount != 7 {
		t.Fatal(auditCount, err)
	}
}
