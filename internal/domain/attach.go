package domain

// AttachTarget is a published, available instance that must stay connected
// to the provider adb server on its loopback ADB port.
type AttachTarget struct {
	InstanceID string
	ADBPort    int
}
