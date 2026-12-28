// Paper-aligned Mermaid theme variables for light and dark modes
export const MERMAID_FONT_FAMILY = 'STIX, EarlySummer, ui-serif, Georgia, Cambria, "Times New Roman", Times, serif'

export function getMermaidConfig(isDark) {
  if (isDark) {
    return {
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      themeVariables: {
        darkMode: true,
        fontFamily: MERMAID_FONT_FAMILY,
        background: '#222124',
        primaryColor: '#313034',
        primaryTextColor: '#e6e5e8',
        primaryBorderColor: '#8e8c94',
        secondaryColor: '#2a292d',
        secondaryTextColor: '#d0ced5',
        secondaryBorderColor: '#84828a',
        tertiaryColor: '#262529',
        tertiaryTextColor: '#d0ced5',
        lineColor: '#9e9ca4',
        textColor: '#e6e5e8',
        mainBkg: '#313034',
        nodeBorder: '#8e8c94',
        clusterBkg: '#28272b',
        clusterBorder: '#84828a',
        edgeLabelBackground: '#222124',
        labelBackground: '#222124',
      },
    }
  }

  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    themeVariables: {
      darkMode: false,
      fontFamily: MERMAID_FONT_FAMILY,
      background: '#f4f3f5',
      primaryColor: '#eae8ed',
      primaryTextColor: '#353437',
      primaryBorderColor: '#7a7880',
      secondaryColor: '#efedf2',
      secondaryTextColor: '#4c4b50',
      secondaryBorderColor: '#807e86',
      tertiaryColor: '#f7f6f8',
      tertiaryTextColor: '#4c4b50',
      lineColor: '#6c6a72',
      textColor: '#353437',
      mainBkg: '#eae8ed',
      nodeBorder: '#7a7880',
      clusterBkg: '#efedf2',
      clusterBorder: '#807e86',
      edgeLabelBackground: '#f4f3f5',
      labelBackground: '#f4f3f5',
    },
  }
}
