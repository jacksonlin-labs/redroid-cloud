package store

import "github.com/jacksonlin-labs/redroid-cloud/controller/internal/domain"

func ensureDisplayName(view *domain.InstanceView) {
	if view.DisplayName == "" {
		view.DisplayName = domain.DefaultInstanceDisplayName(view.ImageID, view.ID)
	}
}
