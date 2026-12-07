import { configureStore } from '@reduxjs/toolkit';
import { authApi } from './api/authApi';
import { labelsApi } from './api/labelsApi';
import { usersApi } from './api/usersApi';
import { expenseApi } from './api/expenseApi';
import { incomeApi } from './api/incomeApi';
import { monthlyTallyApi } from './api/monthlyTallyApi';
import { labelsAdminApi } from './api/labelsAdminApi';
import { onBehalfAdminApi } from './api/onBehalfAdminApi';
import snackbarReducer from './slices/snackbarSlice';

const store = configureStore({
  reducer: {
    [authApi.reducerPath]: authApi.reducer,
    [labelsApi.reducerPath]: labelsApi.reducer,
    [usersApi.reducerPath]: usersApi.reducer,
    [expenseApi.reducerPath]: expenseApi.reducer,
    [incomeApi.reducerPath]: incomeApi.reducer,
    [monthlyTallyApi.reducerPath]: monthlyTallyApi.reducer,
    [labelsAdminApi.reducerPath]: labelsAdminApi.reducer,
    [onBehalfAdminApi.reducerPath]: onBehalfAdminApi.reducer,
    snackbar: snackbarReducer,
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware().concat([
      authApi.middleware,
      labelsApi.middleware,
      usersApi.middleware,
      expenseApi.middleware,
      incomeApi.middleware,
      monthlyTallyApi.middleware,
      labelsAdminApi.middleware,
      onBehalfAdminApi.middleware,
    ]),
});

export default store;
