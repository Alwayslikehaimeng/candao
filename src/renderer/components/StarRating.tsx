interface Props {
  score: number | null
  size?: 'sm' | 'md' | 'lg'
  showScore?: boolean
}

// 紧贴五角星外接边界（x: 1.8~22.2, y: 1.75~21.15），消除左右空白
const STAR_PATH =
  'M12 1.75l3.15 6.38 7.05 1.03-5.1 4.97 1.2 7.02L12 17.84l-6.3 3.31 1.2-7.02-5.1-4.97 7.05-1.03L12 1.75z'
const STAR_VIEWBOX = '1.8 1.75 20.4 19.4'

const sizes = {
  sm: { star: 12, font: 11, gap: 2 },
  md: { star: 16, font: 13, gap: 2.5 },
  lg: { star: 20, font: 15, gap: 3 }
}

/**
 * 五角星是“两头尖、中间胖”的图形，按线性宽度切 20% 时左尖角面积只占 ~5%。
 * 这里按五角星真实水平面积分布做对称映射（0.5 严格对应 50%），让 0.1~0.9 的视觉面积比例与数值一致。
 */
const AREA_CURVE: [number, number][] = [
  [0.0, 0],
  [0.1, 23],
  [0.2, 31],
  [0.3, 38],
  [0.4, 44],
  [0.5, 50],
  [0.6, 56],
  [0.7, 62],
  [0.8, 69],
  [0.9, 77],
  [1.0, 100]
]

function fractionToVisualPercent(fraction: number): number {
  const f = Math.max(0, Math.min(1, fraction))
  if (f === 0) return 0
  if (f === 1) return 100
  for (let i = 0; i < AREA_CURVE.length - 1; i++) {
    const [x0, y0] = AREA_CURVE[i]
    const [x1, y1] = AREA_CURVE[i + 1]
    if (f >= x0 && f <= x1) {
      const t = (f - x0) / (x1 - x0)
      return y0 + t * (y1 - y0)
    }
  }
  return f * 100
}

/**
 * 精确面积百分比五星评分组件（纯 SVG，支持任意小数连续点亮，免疫外部 span 颜色污染）
 */
export default function StarRating({ score, size = 'md', showScore = true }: Props) {
  const s = sizes[size]
  if (score === null || score === undefined || !Number.isFinite(score) || score <= 0) {
    return (
      <span className="star-rating-empty-text" style={{ fontSize: s.font }}>
        -
      </span>
    )
  }

  const clamped = Math.max(0, Math.min(5, score))

  return (
    <div
      className="star-rating-wrap"
      title={`评分 ${clamped.toFixed(2)} / 5.00`}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
    >
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: s.gap }}>
        {Array.from({ length: 5 }).map((_, i) => {
          const fillPercent = fractionToVisualPercent(clamped - i)
          return (
            <div
              key={i}
              style={{
                position: 'relative',
                width: s.star,
                height: s.star,
                flexShrink: 0,
                lineHeight: 0
              }}
            >
              {/* 底层空星 */}
              <svg
                width={s.star}
                height={s.star}
                viewBox={STAR_VIEWBOX}
                style={{ display: 'block' }}
                aria-hidden="true"
              >
                <path d={STAR_PATH} fill="rgba(255, 180, 0, 0.24)" />
              </svg>

              {/* 上层按视觉面积百分比裁剪的亮金星 */}
              {fillPercent > 0 && (
                <div
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: `${fillPercent}%`,
                    height: '100%',
                    overflow: 'hidden'
                  }}
                >
                  <svg
                    width={s.star}
                    height={s.star}
                    viewBox={STAR_VIEWBOX}
                    style={{ display: 'block', minWidth: s.star }}
                    aria-hidden="true"
                  >
                    <path d={STAR_PATH} fill="#FFB400" />
                  </svg>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {showScore && (
        <span className="star-score" style={{ fontSize: s.font }}>
          {clamped.toFixed(1)}
        </span>
      )}
    </div>
  )
}
