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
	require.Equal(t, body, log.Request)
	require.Contains(t, log.Response, "hi there")
}
