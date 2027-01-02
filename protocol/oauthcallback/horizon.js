function landscape() {
  let seed = 193
  function random() {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }

  const round = (n) => Math.round(n * 10) / 10
  let art = `<svg viewBox="0 0 1440 420" preserveAspectRatio="none">
    <defs>
      <linearGradient id="water" x2="0" y2="1">
        <stop stop-color="var(--lake)"/>
        <stop offset="1" stop-color="var(--depth)"/>
      </linearGradient>
      <linearGradient id="mist" x2="0" y2="1">
        <stop stop-color="var(--glow)" stop-opacity="0"/>
        <stop offset="1" stop-color="var(--glow)" stop-opacity=".42"/>
      </linearGradient>
    </defs>
    <g class="birds" stroke="var(--ridge5)" stroke-width="1.8" fill="none" stroke-linecap="round">
      <path d="M842 115q6-1 10 4q3-6 10-7M876 93q8 0 12 5q3-7 11-9M911 113q5-1 8 3q2-4 7-5"/>
    </g><g class="stars" fill="var(--gleam)">`
  for (let i = 0; i < 68; i++) {
    art += `<circle cx="${round(random() * 1440)}" cy="${round(4 + random() * 180)}" r="${round(0.5 + random())}" opacity="${round(0.15 + random() * 0.65)}"/>`
  }
  art += '</g>'

  function pine(x, y, height) {
    const w = round(height * (0.08 + random() * 0.11))
    const tip = `M${round(x)} ${round(y - height)}`
    if (height < 13) return tip + `l${w} ${round(height + 2)}h${round(-2 * w)}Z`
    const outline = [
      [0.43, 0.38],
      [0.21, 0.34],
      [0.74, 0.66],
      [0.44, 0.62],
      [1, 1],
      [0.22, 1],
      [0.22, 1.1],
    ]
    const branch = (dx, dy) => `L${round(x + w * dx)} ${round(y - height + height * dy)}`
    let path = tip
    for (const [dx, dy] of outline) path += branch(dx, dy)
    for (const [dx, dy] of outline.reverse()) path += branch(-dx, dy)
    return path + 'Z'
  }

  function ridge(points, color, noise, trees = 0) {
    let path = ''
    let forest = ''
    const shore = points.at(-1)[1]
    function segment(x, y, u, v, rough) {
      if (u - x > 4) {
        const mx = (x + u) / 2
        const my = (y + v) / 2 + rough * (random() - 0.5)
        segment(x, y, mx, my, rough * 0.63)
        segment(mx, my, u, v, rough * 0.63)
        return
      }
      path += 'L' + round(u) + ' ' + round(v)
      if (!trees) return
      const taper = Math.min(1, Math.max(0, (shore - v) / 28))
      const height = trees * (0.14 + 0.86 * random() ** 2) * taper
      if (height >= 1) forest += pine(u, v, height)
    }
    for (let i = 1; i < points.length; i++) {
      segment(...points[i - 1], ...points[i], noise)
    }
    const start = points[0]
    art += `<g fill="var(--${color})"><path d="M${start.join(' ')}${path}H${start[0]}Z"/><path d="${forest}"/></g>`
  }
  ridge([
    [0, 78], [122, 110], [193, 84], [301, 134], [355, 128], [433, 166], [476, 147],
    [535, 180], [551, 172], [623, 197], [665, 190], [723, 214], [779, 208], [851, 177],
    [930, 185], [1042, 115], [1110, 143], [1200, 87], [1270, 110], [1380, 64], [1440, 93],
    [1441, 273],
  ], 'ridge1', 16)
  ridge([
    [0, 46], [55, 58], [140, 118], [229, 123], [326, 162], [367, 156], [438, 184],
    [538, 208], [596, 215], [671, 233], [748, 222], [815, 239], [847, 230], [912, 221],
    [976, 186], [1030, 179], [1146, 124], [1210, 143], [1260, 128], [1348, 93], [1440, 55],
    [1441, 273],
  ], 'ridge2', 13)
  ridge([
    [0, 120], [130, 163], [254, 171], [298, 191], [361, 196], [427, 219], [510, 221],
    [590, 236], [641, 251], [735, 260], [801, 245], [942, 216], [1018, 208], [1093, 184],
    [1145, 185], [1247, 140], [1376, 127], [1440, 103], [1441, 273],
  ], 'ridge3', 9, 4)
  art += `<path d="M0 135H1440V273H0Z" fill="url(#mist)"/>
    <path d="M0 271H1440V421H0Z" fill="url(#water)"/>`

  function glints(color, opacity, count, center) {
    let streaks = ''
    for (let i = 0; i < count; i++) {
      const t = random() ** 1.5
      const width = (center ? 36 : 94) * random() * (t + 0.35)
      const x = center ? 720 + (random() - 0.5) * (42 + 150 * t) - width / 2 : random() * 1440
      streaks += `M${round(x)} ${round(272 + 148 * t)}h${round(width)}`
    }
    art += `<path stroke="var(--${color})" opacity="${opacity}" stroke-linecap="round" stroke-width="1.3" d="${streaks}"/>`
  }
  glints('ridge4', 0.17, 155, false)
  glints('lake', 0.65, 180, false)
  glints('gleam', 0.64, 96, true)
  ridge([
    [0, 138], [94, 153], [167, 186], [244, 197], [290, 213], [400, 238], [511, 257],
    [600, 272], [644, 276],
  ], 'ridge4', 6, 10)
  ridge([
    [835, 281], [888, 270], [959, 264], [1066, 238], [1150, 230], [1260, 209], [1378, 150],
    [1440, 130], [1441, 281],
  ], 'ridge4', 7, 11)
  ridge([
    [0, 211], [145, 223], [222, 245], [285, 251], [375, 269], [402, 271], [475, 286],
    [492, 292],
  ], 'ridge5', 4, 19)
  ridge([
    [957, 310], [1010, 300], [1107, 292], [1180, 267], [1251, 255], [1324, 218], [1440, 183],
    [1441, 310],
  ], 'ridge5', 6, 19)
  art += `<g fill="var(--ridge5)" opacity=".24">
    <path d="M0 292H492L470 294H438L448 296L376 298L432 300L351 302L366 305L194 318L270 320L0 352Z"/>
    <path d="M957 310H1440V380L1320 352L1336 350L1141 328L1181 326L1020 317L1054 315Z"/>
    </g>`
  ridge([
    [0, 254], [145, 293], [239, 308], [310, 328], [371, 343], [404, 351],
  ], 'front', 5, 40)
  ridge([
    [1120, 375], [1164, 365], [1220, 359], [1337, 308], [1440, 282], [1441, 374],
  ], 'front', 5, 54)
  glints('front', 0.16, 95, false)
  return art + '</svg>'
}

document.querySelector('.land').innerHTML = landscape()
