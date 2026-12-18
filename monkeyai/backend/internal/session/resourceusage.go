package session

type turnResource struct {
	Kind  string `json:"type"`
	ID    string `json:"id"`
	Count int32  `json:"use_count"`
}
