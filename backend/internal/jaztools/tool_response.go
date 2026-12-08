package jaztools

import (
	"crypto/rand"
	"net/http"
	"strconv"
	"sync"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const responseHookHeader = "X-Jaz-Tool-Response-Hook"

type toolResponses struct {
	requests sync.Map
}

func (t *toolResponses) after(req *mcp.CallToolRequest, fn func()) bool {
	if req.Extra == nil {
		return false
	}
	value, ok := t.requests.Load(req.Extra.Header.Get(responseHookHeader))
	if !ok {
		return false
	}
	response := value.(*toolResponse)
	response.mu.Lock()
	defer response.mu.Unlock()
	response.after = append(response.after, fn)
	return true
}

func (t *toolResponses) wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			next.ServeHTTP(w, r)
			return
		}
		// The SDK copies POST headers into RequestExtra on persistent sessions.
		key := rand.Text()
		r.Header.Set(responseHookHeader, key)
		response := &toolResponse{ResponseWriter: w, status: http.StatusOK}
		t.requests.Store(key, response)
		defer t.requests.Delete(key)
		next.ServeHTTP(response, r)
		response.finish(r)
	})
}

type toolResponse struct {
	http.ResponseWriter
	mu      sync.Mutex
	after   []func()
	status  int
	written bool
}

func (r *toolResponse) Unwrap() http.ResponseWriter { return r.ResponseWriter }

func (r *toolResponse) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *toolResponse) Write(body []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.after) > 0 && r.status == http.StatusOK {
		// JSONResponse writes the complete JSON-RPC response in one Write.
		// Frame it so the client can finish reading before the handler returns.
		r.Header().Set("Content-Length", strconv.Itoa(len(body)))
	}
	n, err := r.ResponseWriter.Write(body)
	r.written = err == nil && n == len(body)
	return n, err
}

func (r *toolResponse) finish(req *http.Request) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.after) == 0 || !r.written || r.status != http.StatusOK || req.Context().Err() != nil {
		return
	}
	if err := http.NewResponseController(r.ResponseWriter).Flush(); err != nil {
		return
	}
	for _, fn := range r.after {
		fn()
	}
}
