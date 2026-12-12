import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';

const baseUrl = process.env.REACT_APP_API_URL + '/api';
const selfLabels = new Set(['self', 'me', 'myself']);

export const usersApi = createApi({
  reducerPath: 'usersApi',
  baseQuery: fetchBaseQuery({ baseUrl, credentials: 'include' }),
  tagTypes: ['Users'],
  endpoints: (builder) => ({
    getOnBehalfUsers: builder.query({
      query: () => '/user',
      providesTags: ['Users'],
      transformResponse: (response) => {
        const options = [];
        const userKeyByName = {};
        const selfIds = [];
        (response || []).forEach((entry) => {
          options.push(entry['On-Behalf']);
          userKeyByName[entry['On-Behalf']] = entry.userKey;
          if ([entry.Relationship, entry['On-Behalf']].some((value) =>
            typeof value === 'string' && selfLabels.has(value.trim().toLowerCase()))) {
            selfIds.push(entry.userKey);
          }
        });
        return { options, userKeyByName, selfIds };
      },
    }),
  }),
});

export const { useGetOnBehalfUsersQuery } = usersApi;
