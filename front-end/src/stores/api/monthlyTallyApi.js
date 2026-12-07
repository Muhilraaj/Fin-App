import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';

export const monthlyTallyApi = createApi({
  reducerPath: 'monthlyTallyApi',
  baseQuery: fetchBaseQuery({
    baseUrl: process.env.REACT_APP_API_URL + '/api',
    credentials: 'include',
  }),
  // Recalculate when returning from an income or expense edit.
  keepUnusedDataFor: 0,
  refetchOnMountOrArgChange: true,
  endpoints: (builder) => ({
    getMonthlyTally: builder.query({
      query: (monthYear) => ({ url: '/monthlyTally', params: { monthYear } }),
    }),
  }),
});

export const { useGetMonthlyTallyQuery } = monthlyTallyApi;
