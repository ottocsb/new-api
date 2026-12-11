package middleware

import (
	"bytes"
	"net/http"
	"strings"

	"newapi/common"
	"newapi/constant"
	"newapi/model"

	"github.com/bytedance/gopkg/util/gopool"
	"github.com/gin-gonic/gin"
)

var (
	conversationLogEnabled  = common.GetEnvOrDefaultBool("CONVERSATION_LOG_ENABLED", true)
	conversationLogMaxBytes = common.GetEnvOrDefault("CONVERSATION_LOG_MAX_BYTES", 1<<20) // 请求/响应各自上限
)

// conversationLogWriter 透传响应，同时复制一份（有上限）用于保存。
type conversationLogWriter struct {
	gin.ResponseWriter
	body *bytes.Buffer
}

func (w *conversationLogWriter) Write(b []byte) (int, error) {
	if remain := conversationLogMaxBytes - w.body.Len(); remain > 0 {
		if len(b) > remain {
			w.body.Write(b[:remain])
		} else {
			w.body.Write(b)
		}
	}
	return w.ResponseWriter.Write(b)
}

func (w *conversationLogWriter) WriteString(s string) (int, error) {
	return w.Write([]byte(s))
}

// Unwrap 让 http.ResponseController 能拿到底层连接（流式写超时依赖它）。
func (w *conversationLogWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func truncateConversationBody(b []byte) string {
	if len(b) > conversationLogMaxBytes {
		b = b[:conversationLogMaxBytes]
	}
	return strings.ToValidUTF8(string(b), "")
}

// ConversationLog 保存中转请求的请求体和响应体，供管理员查看。
// 需挂在 Distribute 之后，以便拿到模型名。
func ConversationLog() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !conversationLogEnabled || c.Request.Method != http.MethodPost {
			c.Next()
			return
		}
		writer := &conversationLogWriter{ResponseWriter: c.Writer, body: bytes.NewBuffer(nil)}
		c.Writer = writer
		c.Next()

		var request string
		if storage, err := common.GetBodyStorage(c); err == nil {
			if data, err := storage.Bytes(); err == nil {
				request = truncateConversationBody(data)
			}
		}
		log := &model.ConversationLog{
			CreatedAt:  common.GetTimestamp(),
			UserId:     c.GetInt("id"),
			Username:   common.GetContextKeyString(c, constant.ContextKeyUserName),
			TokenId:    c.GetInt("token_id"),
			TokenName:  c.GetString("token_name"),
			ModelName:  common.GetContextKeyString(c, constant.ContextKeyOriginalModel),
			Path:       c.Request.URL.Path,
			RequestId:  c.GetString(common.RequestIdKey),
			StatusCode: writer.Status(),
			IsStream:   strings.HasPrefix(writer.Header().Get("Content-Type"), "text/event-stream"),
			Request:    request,
			Response:   truncateConversationBody(writer.body.Bytes()),
		}
		gopool.Go(func() {
			if err := model.CreateConversationLog(log); err != nil {
				common.SysError(common.LogText("save conversation log failed: %s", err.Error()))
			}
		})
	}
}
