import { createSlice } from "@reduxjs/toolkit";

import { ThColorScheme } from "@/core/Hooks/useColorScheme";
import { ThContrast } from "@/core/Hooks/useContrast";
import { ThBreakpoints, ThProgressionFormat } from "@/preferences/models";

export interface ThemeStateObject {
  reflow?: string;
  fxl?: string;
  audio?: string;
}

export interface ThemeStateChangePayload {
  type: string;
  payload: {
    key: "reflow" | "fxl" | "audio";
    value?: string;
  }
}

// CLAUDE-ADDED: The user's own override of the position-indicator format, one choice per profile --
// undefined (the default for all three) means "use the developer-configured default" (see
// StatefulReader.tsx's progressionFormatPref), same "unset = fall back" convention as ThemeStateObject.
export interface ProgressionFormatStateObject {
  reflow?: ThProgressionFormat;
  fxl?: ThProgressionFormat;
  webPub?: ThProgressionFormat;
}

export interface ProgressionFormatOverrideChangePayload {
  type: string;
  payload: {
    key: "reflow" | "fxl" | "webPub";
    value?: ThProgressionFormat;
  }
}

export interface ThemeReducerState {
  monochrome: boolean;
  colorScheme: ThColorScheme;
  theme: ThemeStateObject;
  progressionFormat: ProgressionFormatStateObject;
  prefersReducedMotion: boolean;
  prefersReducedTransparency: boolean;
  prefersContrast: ThContrast;
  forcedColors: boolean;
  breakpoint?: ThBreakpoints;
  containerBreakpoint?: ThBreakpoints;
}

// CLAUDE-ADDED: Exported so store.ts can merge this in behind a persisted `theme`/`progressionFormat`
// choice on boot -- see buildPersistedState's comment for why only those are ever persisted, not the
// rest of this slice.
export const initialState: ThemeReducerState = {
  monochrome: false,
  colorScheme: ThColorScheme.light,
  theme: {
    reflow: "auto",
    fxl: "auto",
    audio: "auto"
  },
  progressionFormat: {},
  prefersReducedMotion: false,
  prefersReducedTransparency: false,
  prefersContrast: ThContrast.none,
  forcedColors: false,
  breakpoint: undefined,
  containerBreakpoint: undefined
}

export const themeSlice = createSlice({
  name: "theming",
  initialState,
  reducers: {
    setMonochrome: (state, action) => {
      state.monochrome = action.payload
    },
    setColorScheme: (state, action) => {
      state.colorScheme = action.payload
    },
    setTheme: (state, action: ThemeStateChangePayload) => {
      state.theme[action.payload.key] = action.payload.value || "auto"
    },
    setProgressionFormatOverride: (state, action: ProgressionFormatOverrideChangePayload) => {
      state.progressionFormat[action.payload.key] = action.payload.value
    },
    setReducedMotion: (state, action) => {
      state.prefersReducedMotion = action.payload
    },
    setReducedTransparency: (state, action) => {
      state.prefersReducedTransparency = action.payload
    },
    setContrast: (state, action) => {
      state.prefersContrast = action.payload
    },
    setForcedColors: (state, action) => {
      state.forcedColors = action.payload
    },
    setBreakpoint: (state, action) => {
      state.breakpoint = action.payload
    },
    setContainerBreakpoint: (state, action) => {
      state.containerBreakpoint = action.payload
    }
  }
})

// Action creators are generated for each case reducer function
export const {
  setMonochrome,
  setColorScheme,
  setTheme,
  setProgressionFormatOverride,
  setReducedMotion,
  setReducedTransparency, 
  setContrast, 
  setForcedColors, 
  setBreakpoint,
  setContainerBreakpoint,
} = themeSlice.actions;

export default themeSlice.reducer;