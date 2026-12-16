# Data licenses and attribution

The MIT license covers the code in this repository. It does not cover data. Every source keeps its own terms; the full record for each Toronto source is in [`cities/toronto/registry/sources.json`](cities/toronto/registry/sources.json) and engine-wide feeds are in [`registry/engine.json`](registry/engine.json).

## The baked city tiles

The downloadable Toronto tile archive (`cities/toronto/tiles.env`) combines open geographic datasets:

- © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL): streets, rail, land use, inland water, places
- [Overture Maps Foundation](https://overturemaps.org/) (ODbL): building footprints, Lake Ontario shoreline geometry
- [City of Toronto 3D Massing](https://open.toronto.ca/dataset/3d-massing/) (Open Government Licence – Toronto): 3D building heights and forms
- [City of Toronto Open Data](https://open.toronto.ca/) (Open Government Licence – Toronto): neighbourhood boundaries, TTC GTFS routes & schedules
- USGS / open elevation data: terrain elevation

## Live & scheduled feeds

| Source | Terms & attribution |
|---|---|
| City of Toronto Open Data (RESCU traffic cameras, road restrictions) | Open Government Licence – Toronto |
| Toronto Transit Commission (TTC BusTime GTFS-RT, live service alerts, NTAS next-train arrivals) | Open Government Licence – Toronto / Public TTC service feeds |
| Bike Share Toronto (GBFS v1) | Open Government Licence – Toronto |
| Metrolinx (GO Transit & UP Express GTFS-RT, optional via `METROLINX_API_KEY`) | Metrolinx Access and Use Agreement |
| Environment and Climate Change Canada (MSC GeoMet SWOB & weather alerts) | Open Government Licence – Canada |
| Fisheries and Oceans Canada / CHS IWLS (Toronto Harbour station 13320) | Open Government Licence – Canada |
| adsb.lol / adsb.fi (aircraft) | `adsb.lol` is ODbL (used for public deployments); `adsb.fi` is for personal, non-commercial use |
| Open Waters AIS (vessels) | Free for personal use; credit Open Waters AIS and AISHub |
| Open-Meteo (weather model) | CC BY 4.0 (free tier is non-commercial) |
| CN Tower lighting schedule | Public CN Tower schedule information (`cntower.ca/lighting-schedule`) |
| iNaturalist, CelesTrak / Satvisor, USGS, JPL | Public scientific & observation feeds under each provider's terms |

Living Toronto is an independent open-data experiment, not affiliated with or endorsed by the TTC, Metrolinx, the City of Toronto, Environment and Climate Change Canada, or any data provider. Names and marks belong to their owners.
