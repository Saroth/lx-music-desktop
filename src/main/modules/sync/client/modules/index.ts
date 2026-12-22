import * as list from './list'
import * as dislike from './dislike'
import * as file from './file'
// export * as theme from './theme'


export const callObj = Object.assign({},
  list.handler,
  dislike.handler,
  file.handler,
)


export const modules = {
  list,
  dislike,
  file,
}

export const featureVersion = {
  list: 1,
  dislike: 1,
} as const
