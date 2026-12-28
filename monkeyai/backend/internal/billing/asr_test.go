package billing

import (
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestASRSettlement(t *testing.T) {
	s, user, id := fixture(t)
	ctx := t.Context()
	p := defaultPolicy()
	p.Enabled = true
	p.Mode = "local"
	p.RootCredits = amountText("3")
	setPolicy(t, s, p)
	_, err := s.pool.Exec(ctx, `UPDATE models SET kind='asr',model_id='speech-to-text',provider='baizhiyun',protocol='asr_realtime_ws',advanced_config='{}',asr_config='{"max_duration_seconds":120}',asr_pricing='{"audio_credits_per_minute":"6"}' WHERE id=$1`, id)
	if err != nil {
		t.Fatal(err)
	}
	req := Request{UserID: user, ResourceID: id, Category: "asr"}
	for _, outcome := range []string{"cancelled", "failed", "empty", "written"} {
		req.IdempotencyKey = resource.ID()
		r, err := s.Begin(ctx, req)
		if err != nil || r.AudioSeconds != 30 {
			t.Fatal(r, err)
		}
		if a, e := s.Account(ctx, user); e != nil || a.Available != 0 || a.Frozen != amountText("3") {
			t.Fatal(a, e)
		}
		if err = s.Start(ctx, r.ID); err != nil {
			t.Fatal(err)
		}
		if err = s.PrepareASR(ctx, r.ID, 102400, "user_commit", "task", nil); err != nil {
			t.Fatal(err)
		}
		state := outcome
		if outcome == "empty" {
			state = "written"
		}
		if err = s.EndASR(ctx, r.ID, state, "", outcome != "empty"); err != nil {
			t.Fatal(err)
		}
		if err = s.EndASR(ctx, r.ID, "written", "", true); err != nil {
			t.Fatal(err)
		}
		a, err := s.Account(ctx, user)
		want := amountText("3")
		if outcome == "written" {
			want = amountText("2.68")
		}
		if err != nil || a.Balance != want || a.Frozen != 0 || a.Available != want {
			t.Fatal(outcome, a, err)
		}
	}
}

func TestASRRemoteSettlement(t *testing.T) {
	s, user, id := fixture(t)
	ctx := t.Context()
	w := &walletStub{}
	s.WithWallet(&Wallet{Client: w, BaseURL: "https://baizhiyun.vip", AppID: 4})
	addWalletIdentity(t, s, user, "1001")
	if err := s.BindWallet(ctx, user, user, "1001"); err != nil {
		t.Fatal(err)
	}
	p := defaultPolicy()
	p.Enabled = true
	p.Mode = "remote"
	setPolicy(t, s, p)
	if _, err := s.pool.Exec(ctx, `UPDATE models SET kind='asr',model_id='deepseek-asr',provider='deepseek',protocol='asr_batch_http',advanced_config='{}',asr_config='{"max_duration_seconds":60}',asr_pricing='{"audio_credits_per_minute":"6"}' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	r, err := s.Begin(ctx, Request{UserID: user, Category: "asr", ResourceID: id, IdempotencyKey: resource.ID()})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Start(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	if err = s.PrepareASR(ctx, r.ID, 102400, "user_commit", "", nil); err != nil {
		t.Fatal(err)
	}
	if err = s.EndASR(ctx, r.ID, "written", "", true); err != nil {
		t.Fatal(err)
	}
	if err = s.EndASR(ctx, r.ID, "cancelled", "", false); err != nil {
		t.Fatal(err)
	}
	if len(w.creates) != 1 || len(w.confirms) != 1 || w.creates[0] != w.confirms[0] {
		t.Fatal("远程预扣和确认必须使用同一业务号且只能执行一次")
	}
}

func TestASRQuote(t *testing.T) {
	r := ASRRate{PerMinute: 6000000, Multiplier: 1000000}
	for _, remote := range []bool{true, false} {
		seconds, res, err := r.Quote(120, 3000000, remote)
		if err != nil || seconds != 30 || res != 3000000 {
			t.Fatal(seconds, res, err)
		}
		amount, err := r.amount(3200, remote, false)
		if err != nil || amount != 320000 {
			t.Fatal(amount, err)
		}
		if _, _, err := r.Quote(60, 99999, remote); err == nil {
			t.Fatal("不足一秒不应准入")
		}
		free := ASRRate{Multiplier: 1000000}
		if s, a, err := free.Quote(120, -1, remote); err != nil || s != 120 || a != 0 {
			t.Fatal(s, a, err)
		}
	}
	if _, _, err := r.Quote(121, 4000000, false); err == nil {
		t.Fatal("未拒绝超限时长")
	}
	r.PerMinute = 1
	r.Multiplier = 1500000
	for _, tc := range []struct {
		remote, reserve bool
		want            Amount
	}{{false, true, 2}, {false, false, 2}, {true, true, 10000}, {true, false, 0}} {
		if a, err := r.amount(60000, tc.remote, tc.reserve); err != nil || a != tc.want {
			t.Fatal(tc, a, err)
		}
	}
	r.PerMinute = maxAmount
	if _, err := r.amount(120000, false, false); err == nil {
		t.Fatal("未拒绝金额溢出")
	}
}
