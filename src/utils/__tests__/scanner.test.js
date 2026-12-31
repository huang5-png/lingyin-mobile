import { describe, it, expect } from 'vitest'
import { buildDirectoryTree } from '../scanner.js'

describe('buildDirectoryTree', () => {
  it('正确保留本地文件 relativePath 多层目录结构', () => {
    const audioFiles = [
      { name: '01.mp3', path: '/storage/RJ123456/SEあり/01.mp3', relativePath: 'SEあり/01.mp3' },
      { name: '02.mp3', path: '/storage/RJ123456/SEあり/Bonus/02.mp3', relativePath: 'SEあり/Bonus/02.mp3' },
      { name: '03.mp3', path: '/storage/RJ123456/SEなし/03.mp3', relativePath: 'SEなし/03.mp3' },
    ]
    const tree = buildDirectoryTree(audioFiles, '/storage/RJ123456')
    const dirs = tree.children.filter((c) => c.isDirectory)
    expect(dirs).toHaveLength(2)

    const seAri = dirs.find((d) => d.name === 'SEあり')
    const seNashi = dirs.find((d) => d.name === 'SEなし')
    expect(seAri).toBeDefined()
    expect(seNashi).toBeDefined()
    expect(seAri.audioCount).toBe(2)

    const bonus = seAri.children.find((c) => c.isDirectory && c.name === 'Bonus')
    expect(bonus).toBeDefined()
    expect(bonus.children.filter((c) => !c.isDirectory)).toHaveLength(1)
    expect(seAri.children.filter((c) => !c.isDirectory)).toHaveLength(1)
  })

  it('兼容在线目录的 folder 字段、根目录文件及省略 basePath', () => {
    const audioFiles = [
      { name: 'root.mp3', path: 'https://example.com/root.mp3', folder: '' },
      { name: 'sub.mp3', path: 'https://example.com/a/sub.mp3', folder: 'CD1/DiscA' },
    ]
    const tree = buildDirectoryTree(audioFiles)
    expect(tree.children.filter((c) => !c.isDirectory)).toHaveLength(1)
    const cd1 = tree.children.find((c) => c.isDirectory && c.name === 'CD1')
    expect(cd1).toBeDefined()
    const discA = cd1.children.find((c) => c.isDirectory && c.name === 'DiscA')
    expect(discA).toBeDefined()
    expect(discA.children).toHaveLength(1)
  })
})
