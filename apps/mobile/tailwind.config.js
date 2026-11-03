/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./App.tsx', './index.ts', './src/**/*.{js,jsx,ts,tsx}'],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#6452dd',
          deep: '#5b49d1',
          soft: '#efedff',
        },
        canvas: '#f8f7fb',
        surface: '#fbfaff',
        card: '#ffffff',
        ink: '#171525',
        body: '#4a4654',
        secondary: '#5b6472',
        muted: '#6b667a',
        placeholder: '#6f6a7a',
        line: '#e9e6ee',
        'line-strong': '#e2dfe8',
        danger: { DEFAULT: '#b42318', soft: '#fee4e2' },
        success: { DEFAULT: '#1a7f37', soft: '#e7f6ec' },
        warning: { DEFAULT: '#b54708', soft: '#fff4e5' },
        'status-robocall': '#7a5af8',
      },
      borderRadius: {
        small: '12px',
        icon: '14px',
        input: '16px',
        button: '17px',
        card: '22px',
        panel: '24px',
        mark: '26px',
        empty: '28px',
      },
      fontFamily: {
        sans: ['DMSans_400Regular'],
        'sans-medium': ['DMSans_500Medium'],
        'sans-semibold': ['DMSans_600SemiBold'],
        'sans-bold': ['DMSans_700Bold'],
      },
    },
  },
  plugins: [],
};
