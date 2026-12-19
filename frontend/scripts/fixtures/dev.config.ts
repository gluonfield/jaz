import config from '../../electron.vite.config'

export default (env) => {
  const { main, preload } = config(env)
  delete preload.build.lib
  return { main, preload }
}
