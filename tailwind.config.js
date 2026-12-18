/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  corePlugins: { preflight: false },
  theme: {
    extend: {
      colors: {
        forge: {
          950: "#07131f",
          900: "#0d1d2b",
          800: "#122638",
          700: "#20394a",
          mint: "#54e0bd",
          blue: "#70b9ff"
        }
      },
      boxShadow: {
        glow: "0 0 32px rgb(84 224 189 / 12%)"
      }
    }
  },
  plugins: []
};
