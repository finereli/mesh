import { makeApi } from '$shared/lib/api'
import { makePush } from '$shared/lib/push'
import { auth } from './auth.svelte'

export const { api, apiJson } = makeApi(auth)
export const push = makePush({ apiJson, storageKey: 'mesh.push.v1' })
