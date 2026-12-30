import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{js,ts,jsx,tsx,mdx}', './components/**/*.{js,ts,jsx,tsx,mdx}', './lib/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        background: 'hsla(var(--background), <alpha-value>)',
        foreground: 'hsla(var(--foreground), <alpha-value>)',
        card: 'hsla(var(--card), <alpha-value>)',
        'card-foreground': 'hsla(var(--card-foreground), <alpha-value>)',
        popover: 'hsla(var(--popover), <alpha-value>)',
        'popover-foreground': 'hsla(var(--popover-foreground), <alpha-value>)',
        primary: 'hsla(var(--primary), <alpha-value>)',
        'primary-foreground': 'hsla(var(--primary-foreground), <alpha-value>)',
        secondary: 'hsla(var(--secondary), <alpha-value>)',
        'secondary-foreground': 'hsla(var(--secondary-foreground), <alpha-value>)',
        muted: 'hsla(var(--muted), <alpha-value>)',
        'muted-foreground': 'hsla(var(--muted-foreground), <alpha-value>)',
        accent: 'hsla(var(--accent), <alpha-value>)',
        'accent-foreground': 'hsla(var(--accent-foreground), <alpha-value>)',
        destructive: 'hsla(var(--destructive), <alpha-value>)',
        'destructive-foreground': 'hsla(var(--destructive-foreground), <alpha-value>)',
        border: 'hsla(var(--border), <alpha-value>)',
        input: 'hsla(var(--input), <alpha-value>)',
        ring: 'hsla(var(--ring), <alpha-value>)',
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
    },
  },
  plugins: [],
};

export default config;
