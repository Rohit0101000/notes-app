const P = (d: string) => (props: { size?: number }) => (
  <svg width={props.size ?? 22} height={props.size ?? 22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
)

export const IconPlus = P('M12 5v14M5 12h14')
export const IconBack = P('M15 18l-6-6 6-6')
export const IconSearch = P('M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3')
export const IconNotes = P('M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 8h6M9 12h6M9 16h3')
export const IconTrash = P('M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3')
export const IconSettings = P('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z')
export const IconPin = P('M12 17v5M9 4h6l-1 6 4 4H6l4-4-1-6z')
export const IconSort = P('M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4')
export const IconX = P('M18 6L6 18M6 6l12 12')
export const IconCheck = P('M20 6L9 17l-5-5')
export const IconRestore = P('M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5')
export const IconTag = P('M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01')
export const IconDownload = P('M12 3v12M7 10l5 5 5-5M5 21h14')
export const IconUpload = P('M12 21V9M7 14l5-5 5 5M5 3h14')
export const IconList = P('M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01')
export const IconChecklist = P('M3 5l2 2 3-3M3 12l2 2 3-3M3 19l2 2 3-3M11 6h10M11 13h10M11 20h10')
export const IconNumbered = P('M10 6h11M10 12h11M10 18h11M4 4v4M3 18h3l-3 3h3')
export const IconMore = P('M12 6h.01M12 12h.01M12 18h.01')
export const IconGrid = P('M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z')
export const IconRows = P('M4 5h16v5H4zM4 14h16v5H4z')
export const IconPalette = P('M12 21a9 9 0 1 1 9-9c0 2.2-1.8 3-3.5 3H16a2 2 0 0 0-1.5 3.3A1.7 1.7 0 0 1 12 21zM7.5 11h.01M10 7h.01M14.5 7h.01M17 11h.01')
export const IconCopy = P('M9 9h11v11H9zM5 15H4V4h11v1')
