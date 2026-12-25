import { MovieDetail, MovieStreamingDetail } from '@utils/scrapers/animeMovie';
import { ComicsDetail, ComicsReading } from '@utils/scrapers/comicsv2';
import { FilmDetail_Stream, FilmDetails_Detail } from '@utils/scrapers/film';
import { KomikuDetail, KomikuReading } from '@utils/scrapers/komiku';
import { NovelDetail, NovelReading } from '@utils/scrapers/novel';
import { AniDetail, AniStreaming, EpisodeBaruHome } from './anime';

type HomeNavigator = {
  AnimeList: undefined;
  Utilitas: undefined;
  Search: undefined;
  Saya: undefined;
};

type RootStackNavigator = {
  connectToServer: undefined;
  CbzReader: {
    fileUrl: string;
  };
  Home: {
    data: EpisodeBaruHome;
  };
  AnimeDetail: {
    data: AniDetail;
    link: string;
  };
  MovieDetail: {
    data: MovieDetail;
    link: string;
  };
  FilmDetail: {
    data: FilmDetails_Detail | FilmDetail_Stream;
    link: string;
  };
  ComicsDetail: {
    data: KomikuDetail | ComicsDetail;
    link: string;
  };
  ComicsReading: {
    data: KomikuReading | ComicsReading;
    link: string;
    historyData: {
      lastDuration?: number;
    };
  };
  NovelDetail: {
    data: NovelDetail;
    link: string;
  };
  NovelReading: {
    data: NovelReading;
    link: string;
    historyData?: {
      lastDuration?: number;
    };
  };
  FromUrl: {
    link: string;
    title: string;
    type?: 'comics' | 'anime' | 'movie' | 'film' | 'novel';
    historyData?: {
      resolution: string;
      lastDuration: number;
    };
  };
  Video: {
    data: AniStreaming | MovieStreamingDetail;
    link: string;
    historyData?: {
      resolution: string | undefined;
      lastDuration: number;
    };
    isMovie?: boolean;
  };
  Video_Film: {
    data: FilmDetail_Stream;
    historyData?: {
      resolution: string | undefined;
      lastDuration: number;
    };
    link: string;
  };
  NeedUpdate:
    | {
        nativeUpdate: true;
        latestVersion: string;
        changelog: string;
        download: string;
      }
    | {
        nativeUpdate: false;
        changelog: string;
        size: number;
      };
  Blocked: {
    title: string;
    url: string;
    data: AniDetail | KomikuDetail;
  };
  FailedToConnect: undefined;
  Maintenance: {
    message?: string;
  };
  SeeMore: {
    type: 'AnimeList' | 'MovieList' | 'ComicsList' | 'FilmList' | 'SeriesList' | 'NovelList';
  };
  SyncSettings: undefined;
  ErrorScreen: { error: Error };
};

type UtilsStackNavigator = {
  ChooseScreen: undefined;
  SearchAnimeByImage: undefined;
  Changelog: undefined;
  Setting: undefined;
  About: undefined;
  SupportDev: undefined;
};

type SayaDrawerNavigator = {
  History: undefined;
  WatchLater: undefined;
};

export type { HomeNavigator, RootStackNavigator, SayaDrawerNavigator, UtilsStackNavigator };
