package threadcontext

import "testing"

func transcript(text ...string) []Record {
	rows := make([]Record, len(text))
	for i, value := range text {
		rows[i].Seq = int64(i + 1)
		rows[i].Text = value
	}
	return rows
}

func TestMatchesPrecedeNeighbors(t *testing.T) {
	for count, rows := range map[int][]Record{
		1: transcript("before", "needle", "after"),
		2: transcript("before", "needle one", "between", "needle two", "after"),
	} {
		page, err := (Request{Query: "needle", Context: 1, Limit: count}).Read(Session{}, rows)
		if err != nil || page.MatchCount != count || !page.Truncated || len(page.Messages) != count {
			t.Fatalf("expected %d matches with context truncated, got %+v, %v", count, page, err)
		}
		for i, m := range page.Messages {
			if !m.Matched || m.Text != rows[2*i+1].Text || rows[2*i+1].Matched {
				t.Fatalf("unexpected match or mutated transcript: %+v", m)
			}
		}
	}
}

func TestPagingAndTextLimit(t *testing.T) {
	rows := transcript("one", "two", "three", "four", "ééééé")
	page, err := (Request{BeforeSeq: 5, Limit: 2}).Read(Session{}, rows)
	if err != nil || page.Mode != "before" || len(page.Messages) != 2 || page.Messages[0].Seq != 3 || page.Messages[1].Seq != 4 ||
		!page.HasMoreBefore || !page.HasMoreAfter || page.NextBeforeSeq != 3 || page.NextAfterSeq != 4 {
		t.Fatalf("page = %+v, %v", page, err)
	}
	page, err = (Request{AroundSeq: 5, Limit: 1, MaxTextChars: 4}).Read(Session{}, rows)
	if err != nil || len(page.Messages) != 1 || page.Messages[0].Text != "éééé..." || !page.Messages[0].Truncated {
		t.Fatalf("around page = %+v, %v", page, err)
	}
}

func TestRejectInvalidReads(t *testing.T) {
	for _, req := range []Request{{IncludeTools: "compressed"}, {BeforeSeq: 2, AfterSeq: 3}, {AroundSeq: 1, Query: "x"}, {Limit: -1}} {
		if _, err := req.Read(Session{}, nil); err == nil {
			t.Errorf("accepted %+v", req)
		}
	}
}
