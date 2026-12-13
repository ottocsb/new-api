package middleware

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"newapi/common"
	"newapi/model"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestConversationLogSavesRequestAndResponse(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:convlog?mode=memory&cache=shared"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.ConversationLog{}))
	oldDB := model.DB
	model.DB = db
	defer func() { model.DB = oldDB }()

	gin.SetMode(gin.TestMode)
	engine := gin.New()
	engine.POST("/v1/chat/completions", func(c *gin.Context) {
		c.Set("id", 7)
		c.Set("username", "alice")
		c.Set("original_model", "gpt-test")
		c.Next()
	}, ConversationLog(), func(c *gin.Context) {
		_, _ = common.GetRequestBody(c)
		c.String(http.StatusOK, `{"choices":[{"message":{"content":"hi there"}}]}`)
	})

	body := `{"model":"gpt-test","messages":[{"role":"user","content":"你好"}]}`
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(body))
	w := httptest.NewRecorder()
	engine.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)
	require.Contains(t, w.Body.String(), "hi there")

	var log model.ConversationLog
	require.Eventually(t, func() bool { return db.First(&log).Error == nil }, 2*time.Second, 20*time.Millisecond)
	require.Equal(t, 7, log.UserId)
	require.Equal(t, "alice", log.Username)
	require.Equal(t, "gpt-test", log.ModelName)
	require.JSONEq(t, `{"model":"gpt-test","messages":[{"role":"user","content":"你好"}],"_omitted":0,"_system_hash":"e3b0c442"}`, log.Request)
	require.Contains(t, log.Response, "hi there")
}

func TestConversationIdStableAcrossRounds(t *testing.T) {
	round1 := []byte(`{"messages":[{"role":"system","content":"sys"},{"role":"user","content":"写首诗"}]}`)
	round2 := []byte(`{"messages":[{"role":"system","content":"sys"},{"role":"user","content":[{"type":"text","text":"写首诗","cache_control":{"type":"ephemeral"}}]},{"role":"assistant","content":"..."},{"role":"user","content":"再来一首"}]}`)
	other := []byte(`{"messages":[{"role":"user","content":"别的话题"}]}`)
	gemini := []byte(`{"contents":[{"role":"user","parts":[{"text":"写首诗"}]}]}`)

	id := conversationIdOf(1, nil, round1)
	require.NotEmpty(t, id)
	require.Equal(t, id, conversationIdOf(1, nil, round2))
	require.Equal(t, id, conversationIdOf(1, nil, gemini))
	require.NotEqual(t, id, conversationIdOf(1, nil, other))
	require.NotEqual(t, id, conversationIdOf(2, nil, round1))
	require.Empty(t, conversationIdOf(1, nil, []byte(`{"prompt":"x"}`)))
}

func TestConversationIdPrefersClientSessionHeader(t *testing.T) {
	claude := http.Header{}
	claude.Set("X-Claude-Code-Session-Id", "s1")
	codex := http.Header{}
	codex.Set("session-id", "s1")
	a := conversationIdOf(1, claude, []byte(`{"messages":[{"role":"user","content":"a"}]}`))
	b := conversationIdOf(1, claude, []byte(`{"messages":[{"role":"user","content":"b"}]}`))
	require.Equal(t, a, b)
	require.Equal(t, a, conversationIdOf(1, codex, nil))
	require.NotEqual(t, a, conversationIdOf(2, claude, nil))
	require.NotEqual(t, a, conversationIdOf(1, nil, []byte(`{"messages":[{"role":"user","content":"a"}]}`)))
}

func TestIncrementalRequestKeepsOnlyNewMessages(t *testing.T) {
	first := []byte(`{"system":"s","tools":[{"name":"t"}],"messages":[{"role":"user","content":"a"}]}`)
	require.JSONEq(t,
		`{"system":"s","tools":[{"name":"t"}],"messages":[{"role":"user","content":"a"}],"_omitted":0,"_system_hash":"0f465777"}`,
		string(incrementalRequest(first)))

	next := []byte(`{"system":"s","tools":[{"name":"t"}],"messages":[{"role":"user","content":"a"},{"role":"assistant","content":"A"},{"role":"user","content":[{"type":"tool_result","content":"r"}]}]}`)
	require.JSONEq(t,
		`{"messages":[{"role":"user","content":[{"type":"tool_result","content":"r"}]}],"_omitted":2,"_system_hash":"0f465777"}`,
		string(incrementalRequest(next)))

	// OpenAI Responses：function_call 为模型产出
	responses := []byte(`{"instructions":"i","input":[{"role":"user","content":"q"},{"type":"function_call","name":"f"},{"type":"function_call_output","output":"o"}]}`)
	require.JSONEq(t,
		`{"input":[{"type":"function_call_output","output":"o"}],"_omitted":2,"_system_hash":"a05447c5"}`,
		string(incrementalRequest(responses)))

	require.Equal(t, "not json", string(incrementalRequest([]byte("not json"))))
}
