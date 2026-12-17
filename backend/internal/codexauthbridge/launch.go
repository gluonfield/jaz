package codexauthbridge

import "os"

const nativeExecutableEnv = "JAZ_CODEX_EXECUTABLE"

var pluginFeatures = [...]string{"apps", "plugins", "remote_plugin"}

// skills/list uses the app-server startup config. Thread creation and resume
// replace its features table, so both layers must exclude provider plugins.
func ConfigureLaunch(env map[string]string, config map[string]any) error {
	features, _ := config["features"].(map[string]any)
	if features == nil {
		features = make(map[string]any)
		config["features"] = features
	}
	for _, name := range pluginFeatures {
		delete(config, "features."+name)
		features[name] = false
	}
	if native := env["CODEX_PATH"]; native != "" {
		proxy, err := os.Executable()
		if err != nil {
			return err
		}
		env[nativeExecutableEnv] = native
		env["CODEX_PATH"] = proxy
	}
	return nil
}

func AppServerArgs(overrides ...string) []string {
	args := append([]string{"app-server"}, overrides...)
	for _, name := range pluginFeatures {
		args = append(args, "-c", "features."+name+"=false")
	}
	return args
}
